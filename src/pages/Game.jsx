import { useState, useEffect, useRef, useCallback } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import QRCode from 'qrcode'
import { supabase } from '../lib/supabase'
import { getMapStyles, isDarkTheme } from '../lib/theme'
import { loadLobbyPlayers, isOnline, teamColor } from '../lib/players'
import { getDeviceId } from '../lib/device'
import useAuth from '../hooks/useAuth'
import useLocation from '../hooks/useLocation'
import { Notifs } from '../lib/notify'
import { useTranslation } from '../lib/i18n'

// ── Helpers ────────────────────────────────────────────────
// Kryptografisch zufälliger 6-Zeichen-Code (kein Math.random –
// die Codes sind ratbar, wenn das Spiel-Startzeit bekannt ist)
function generateCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  const arr = new Uint32Array(6)
  if (crypto?.getRandomValues) crypto.getRandomValues(arr)
  else for (let i = 0; i < 6; i++) arr[i] = Math.floor(Math.random() * 0xFFFFFFFF)
  return Array.from(arr, n => chars[n % chars.length]).join('')
}

function distanceMeters(lat1,lon1,lat2,lon2) {
  const R=6371000,dLat=(lat2-lat1)*Math.PI/180,dLon=(lon2-lon1)*Math.PI/180
  const a=Math.sin(dLat/2)**2+Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLon/2)**2
  return R*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a))
}
function formatDistance(m) { return m<1000?`${Math.round(m)}m`:`${(m/1000).toFixed(1)}km` }
function formatTime(ms) {
  if(!ms||ms<0) return ''
  const s=Math.floor(ms/1000)
  return `${Math.floor(s/60)}:${(s%60).toString().padStart(2,'0')}`
}
function secondsSince(iso) {
  const timestamp = Date.parse(iso)
  return Number.isFinite(timestamp) ? Math.max(0, (Date.now() - timestamp) / 1000) : null
}
function bearing(lat1,lon1,lat2,lon2) {
  const r=d=>d*Math.PI/180
  const y=Math.sin(r(lon2-lon1))*Math.cos(r(lat2))
  const x=Math.cos(r(lat1))*Math.sin(r(lat2))-Math.sin(r(lat1))*Math.cos(r(lat2))*Math.cos(r(lon2-lon1))
  return (Math.atan2(y,x)*180/Math.PI+360)%360
}
function cardinal(deg) { return ['N','NO','O','SO','S','SW','W','NW'][Math.round(((deg%360)/45))%8] }

// GPS-Genauigkeit (Meter) → Pixel bei aktuellem Zoom (Web-Mercator)
function metersToPx(map, lat, meters) {
  const mPerPx = 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, map.getZoom())
  return mPerPx > 0 ? meters / mPerPx : 0
}
// Fixes schlechter als ~100m (GPS-Jitter) verwerfen, sobald ein guter Fix existiert –
// verhindert, dass ein Ping beim Zoomen auf eine andere Straße springt
const ACCURACY_MAX = 100

function BatteryIcon({ level, charging }) {
  if(level==null) return null
  const color=level<=20?'#ef4444':level<=40?'#f97316':'#22c55e'
  const fill=Math.max(0,Math.min(100,level))/100
  return (
    <span className="inline-flex items-center gap-0.5 text-xs" style={{color}}>
      <svg width="16" height="10" viewBox="0 0 16 10">
        <rect x="0" y="1" width="13" height="8" rx="1.5" fill="none" stroke={color} strokeWidth="1.2"/>
        <rect x="13.5" y="3.5" width="2" height="3" rx="0.5" fill={color}/>
        <rect x="1" y="2" width={11*fill} height="6" rx="0.8" fill={color}/>
      </svg>
      {charging?'⚡':''}{level}%
    </span>
  )
}

function LocationSendCountdown({ lastReceivedAt, intervalSeconds, now, lang }) {
  const isEnglish = lang === 'en'
  const receivedAtMs = lastReceivedAt ? Date.parse(lastReceivedAt) : NaN
  let label

  if (!Number.isFinite(receivedAtMs)) {
    label = isEnglish ? 'Waiting for first confirmed location' : 'Warte auf ersten bestätigten Standort'
  } else {
    const remainingMs = receivedAtMs + intervalSeconds * 1000 - now
    label = remainingMs <= 0
      ? (isEnglish ? 'Due – waiting for GPS/connection' : 'Fällig – wartet auf GPS/Verbindung')
      : `${isEnglish ? 'Next attempt no earlier than' : 'Nächster Versuch frühestens in'} ${formatTime(Math.ceil(remainingMs / 1000) * 1000)}`
  }

  return <p className="text-[11px] mt-0.5 text-gray-500">{label}</p>
}

// Keep the one-second clock updates local so the full game screen, map HUD,
// and player controls do not all render again on every tick.
function GameClock({ updatedAt, timeLimit, isHost, onEnd }) {
  const [value, setValue] = useState(null)

  useEffect(() => {
    if (!updatedAt) { setValue(null); return }
    const startMs = new Date(updatedAt).getTime()
    const limitMs = timeLimit ? timeLimit * 60 * 1000 : null
    let ended = false
    const tick = () => {
      if (limitMs) {
        const left = Math.max(0, limitMs - (Date.now() - startMs))
        setValue(left)
        if (left === 0 && isHost && !ended) {
          ended = true
          onEnd('time_limit')
        }
      } else {
        setValue(Date.now() - startMs)
      }
    }
    tick()
    const interval = setInterval(tick, 1000)
    return () => clearInterval(interval)
  }, [updatedAt, timeLimit, isHost, onEnd])

  if (value === null) return null
  if (timeLimit) {
    return value < 60000
      ? <div className="px-2.5 py-1 rounded-xl text-xs font-black bg-red-500 text-white">⏱ {formatTime(value)}</div>
      : <div className="px-2.5 py-1 rounded-xl text-xs font-black" style={{background:'var(--md-surface-container)',color:'var(--md-on-surface)'}}>⏱ {formatTime(value)}</div>
  }
  return <div className="px-2.5 py-1 rounded-xl text-xs font-mono font-black" style={{background:'var(--md-surface-container)',color:'var(--md-on-surface)'}}>{formatTime(value)}</div>
}

function createCircleGeoJSON(lngC,latC,radiusM,steps=64) {
  const R=6371000,pts=[]
  for(let i=0;i<=steps;i++) {
    const a=(i/steps)*2*Math.PI
    pts.push([lngC+((radiusM*Math.cos(a))/R)*(180/Math.PI)/Math.cos(latC*Math.PI/180),latC+((radiusM*Math.sin(a))/R)*(180/Math.PI)])
  }
  return {type:'Feature',geometry:{type:'Polygon',coordinates:[pts]}}
}

function markerColor(player,myPlayer) {
  if(player.id===myPlayer?.id) return myPlayer.role==='hunter'?'#ef4444':'#3b82f6'
  if(player.role==='hunter') return '#f97316'
  return '#3b82f6'
}

function stableSignalNoise(seed) {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i++) hash = Math.imul(hash ^ seed.charCodeAt(i), 16777619)
  return (hash >>> 0) / 4294967295
}

// ── Radar View ─────────────────────────────────────────────
function RadarView({ myPos, visiblePositions, players, myPlayer, headingActive, headingRef, maxRadius, noiseEnabled, noiseStrength, movementSignalEnabled, movementSignalMode, movementStrength }) {
  const { t } = useTranslation()
  const [heading, setHeading] = useState(headingRef.current)
  const [movementFactor, setMovementFactor] = useState(0)
  const movementRef = useRef(null)

  useEffect(() => {
    if (!myPos) return
    const accuracy = Number(myPos.accuracy)
    const timestamp = typeof myPos.timestamp === 'number'
      ? myPos.timestamp
      : Date.parse(myPos.timestamp) || Date.now()
    if (!Number.isFinite(timestamp) || !Number.isFinite(myPos.latitude) || !Number.isFinite(myPos.longitude)) return
    const previous = movementRef.current
    if (previous && timestamp <= previous.timestamp) return

    let estimatedSpeed = null
    if (previous && accuracy <= 35 && previous.accuracy <= 35) {
      const elapsed = (timestamp - previous.timestamp) / 1000
      if (elapsed >= 2 && elapsed <= 60) {
        const distance = distanceMeters(previous.latitude, previous.longitude, myPos.latitude, myPos.longitude)
        const noiseFloor = Math.max(4, (accuracy + previous.accuracy) * 0.2)
        estimatedSpeed = distance > noiseFloor ? distance / elapsed : 0
      }
    }
    const reportedSpeed = Number(myPos.speed)
    if (accuracy <= 35 && Number.isFinite(reportedSpeed) && reportedSpeed > 0.8 && reportedSpeed <= 8) {
      estimatedSpeed = reportedSpeed
    }
    if (estimatedSpeed == null || !Number.isFinite(estimatedSpeed)) {
      // Preserve the last good movement estimate through inaccurate fixes,
      // but establish a fresh baseline after the next accurate fix.
      if (accuracy <= 35) movementRef.current = {
        timestamp, latitude: myPos.latitude, longitude: myPos.longitude, accuracy,
        factor: previous?.factor ?? movementFactor,
      }
      return
    }

    const factor = Math.max(0, Math.min(1, (estimatedSpeed - 0.6) / 2.4))
    movementRef.current = {
      timestamp, latitude: myPos.latitude, longitude: myPos.longitude, accuracy, factor,
    }
    setMovementFactor(current => Math.abs(current - factor) < 0.04 ? current : factor)
  }, [myPos?.timestamp, myPos?.latitude, myPos?.longitude, myPos?.accuracy, myPos?.speed, movementFactor])

  useEffect(() => {
    const interval = setInterval(() => setHeading(headingRef.current), 300)
    return () => clearInterval(interval)
  }, [headingRef])

  const blips = !myPos || !myPlayer ? [] : Object.entries(visiblePositions)
    .filter(([pid]) => pid !== myPlayer.id)
    .map(([pid, pos]) => {
      const player = players.find(candidate => candidate.id === pid)
      if (!player || player.status !== 'active') return null
      const distance = distanceMeters(myPos.latitude, myPos.longitude, pos.latitude, pos.longitude)
      const direction = bearing(myPos.latitude, myPos.longitude, pos.latitude, pos.longitude)
      const baseNoise = noiseEnabled ? Math.max(0, Math.min(100, Number(noiseStrength) || 0)) / 100 : 0
      const movementPenalty = movementSignalMode === 'still_clearer' ? movementFactor : 1 - movementFactor
      const movementNoise = movementSignalEnabled
        ? Math.max(0, Math.min(100, Number(movementStrength) || 0)) / 100 * movementPenalty
        : 0
      const signalNoise = Math.min(1, baseNoise + movementNoise)
      // Der Zufall bleibt pro übermitteltem GPS-Fix und Ziel stabil, damit die
      // Anzeige innerhalb eines Fixes ruhig ist und erst beim nächsten Fix neu rauscht.
      const seed = `${myPlayer.id}:${player.id}:${pos.recorded_at || ''}`
      const angleNoise = (stableSignalNoise(`${seed}:angle`) * 2 - 1) * 50 * signalNoise
      const distanceNoise = (stableSignalNoise(`${seed}:distance`) * 2 - 1) * 0.4 * signalNoise
      const signalDistance = Math.max(0, distance * (1 + distanceNoise))
      return {
        id: pid,
        name: player.display_name || '?',
        role: player.role,
        distance: signalDistance,
        angle: ((direction - heading + angleNoise) % 360 + 360) % 360,
        fraction: signalDistance / maxRadius,
        initial: (player.display_name || '?')[0].toUpperCase(),
      }
    })
    .filter(Boolean)
    .sort((a, b) => a.distance - b.distance)

  const size=300,center=size/2,maxR=center-28
  const closest=blips[0]
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center px-6" style={{background:'var(--md-surface)'}}>
      {!headingActive&&(
        <div className="mb-4 px-4 py-2 rounded-xl text-center" style={{background:'var(--md-error-container)'}}>
          <p className="m3-label-small" style={{color:'var(--md-on-error-container)'}}>{t('game.radar.compass.warn')}</p>
        </div>
      )}
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        {[0.34,0.67,1].map((f,i)=>(
          <circle key={i} cx={center} cy={center} r={maxR*f} fill="none" stroke="var(--md-outline-variant)" strokeWidth={i===2?2:1.2} strokeDasharray={i<2?'4 5':'0'}/>
        ))}
        <line x1={center} y1={center-maxR} x2={center} y2={center+maxR} stroke="var(--md-outline-variant)" strokeWidth="1"/>
        <line x1={center-maxR} y1={center} x2={center+maxR} y2={center} stroke="var(--md-outline-variant)" strokeWidth="1"/>
        <text x={center} y={center-maxR-8} textAnchor="middle" fontSize="12" fontWeight="800" fill="var(--md-on-surface-variant)">N</text>
        <circle cx={center} cy={center} r="11" fill={myPlayer?.role==='hunter'?'#ef4444':'#3b82f6'} stroke="white" strokeWidth="3"/>
        {blips.map(b=>{
          const rad=(b.angle-90)*Math.PI/180
          const r=Math.min(b.fraction,1)*maxR
          const x=center+r*Math.cos(rad),y=center+r*Math.sin(rad)
          const color=b.role==='hunter'?'#f97316':'#3b82f6'
          return (
            <g key={b.id} opacity={b.fraction>1?0.5:1}>
              <circle cx={x} cy={y} r="13" fill={color} stroke="white" strokeWidth="2.5"/>
              <text x={x} y={y+4} textAnchor="middle" fontSize="11" fontWeight="900" fill="white">{b.initial}</text>
            </g>
          )
        })}
      </svg>
      <div className="mt-6 text-center">
        {closest ? (
          <>
            <p className="m3-label-medium mb-1" style={{color:'var(--md-on-surface-variant)'}}>{t('game.radar.nearest', { name: closest.name, role: closest.role==='hunter'?'🎯':'🏃' })}</p>
            <p className="font-mono font-black text-4xl" style={{color:closest.distance<50?'#ef4444':'var(--md-on-surface)'}}>{formatDistance(closest.distance)}</p>
            <p className="m3-body-small mt-1" style={{color:'var(--md-on-surface-variant)'}}>{t('game.radar.dir', { dir: cardinal(closest.angle) })}</p>
          </>
        ) : (
          <p className="m3-body-medium" style={{color:'var(--md-on-surface-variant)'}}>{t('game.radar.none')}</p>
        )}
      </div>
      {blips.length>1&&(
        <div className="mt-4 flex flex-wrap gap-2 justify-center max-w-xs">
          {blips.slice(1).map(b=>(
            <div key={b.id} className="px-2.5 py-1 rounded-full text-xs font-semibold" style={{background:'var(--md-surface-container)',color:'var(--md-on-surface-variant)'}}>
              {b.name}: {formatDistance(b.distance)}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const DEFAULT_SETTINGS = {
  gps_interval:30,runner_gps_interval:300,
  radar_noise_enabled:false,radar_noise_strength:50,
  radar_movement_signal_enabled:false,radar_movement_signal_mode:'moving_clearer',radar_movement_strength:50,
  hunter_sees_runners:true,runners_see_hunter:false,
  all_see_all:false,runners_see_runners:false,
  proximity_thresholds:[100,50,20],catch_timeout:60,
  time_limit:null,play_radius:0,
  head_start_enabled:false,head_start_seconds:120,zone_exit_alert:true,
}
const SPECTATOR_PRIV_DIST=50

export default function Game() {
  const { t, lang } = useTranslation()
  const tRef=useRef(t); tRef.current=t
  const { id }=useParams()
  const navigate=useNavigate()
  const { user }=useAuth()

  const mapContainer=useRef(null)
  const mapRef=useRef(null)
  const markersRef=useRef({})
  const tokenRef=useRef(null)
  const mapStyleIdx=useRef(0)

  // Map interaction tracking – verhindert auto-center wenn User manuell navigiert
  const userPanningRef=useRef(false)
  const panTimeoutRef=useRef(null)

  const [lobby,setLobby]=useState(null)
  const [rawSettings,setRawSettings]=useState(null)
  const [players,setPlayers]=useState([])
  const [positions,setPositions]=useState({})
  const [myPlayer,setMyPlayer]=useState(null)
  const [blocked,setBlocked]=useState(false) // anderes Gerät in dieser Lobby
  const [loading,setLoading]=useState(true)
  const [mapReady,setMapReady]=useState(false)

  const settings={...DEFAULT_SETTINGS,...(rawSettings||{})}

  const [showPlayers,setShowPlayers]=useState(false)
  const [showCapture,setShowCapture]=useState(false)
  const [captureMode,setCaptureMode]=useState(null)
  const [myCode,setMyCode]=useState(null)
  const [myQr,setMyQr]=useState(null)
  const [codeExpiry,setCodeExpiry]=useState(null)
  const [codeStatus,setCodeStatus]=useState('pending')
  const [pendingCodeId,setPendingCodeId]=useState(null)
  const [hunterInput,setHunterInput]=useState('')
  const [capLoading,setCapLoading]=useState(false)
  const [capError,setCapError]=useState('')
  const [caughtDlg,setCaughtDlg]=useState(false)
  const [showHunterScan,setShowHunterScan]=useState(false)
  const hunterVideoRef=useRef(null)
  const hunterScanRef=useRef(null)
  const hunterStreamRef=useRef(null)

  // Fang-QR-Code lokal generieren (statt extern über api.qrserver.com) –
  // der Code ist ein In-Game-Secret und soll keinen Drittanbieter sehen.
  useEffect(() => {
    if (!myCode) { setMyQr(null); return }
    let cancelled = false
    QRCode.toDataURL(myCode, { width: 336, margin: 4, errorCorrectionLevel: 'M' })
      .then(u => { if (!cancelled) setMyQr(u) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [myCode])

  const [proxAlert,setProxAlert]=useState(null)
  const [headStartLeft,setHeadStartLeft]=useState(null)
  const notifiedThresholdsRef=useRef(new Set())
  const proximityPrevRef=useRef(null)
  const proximityConfigRef=useRef('')
  const proxBannerTimerRef=useRef(null)

  useEffect(()=>{ notifiedThresholdsRef.current=new Set(); proximityPrevRef.current=null; proximityConfigRef.current='' },[id])
  useEffect(()=>()=>{ if(proxBannerTimerRef.current) clearTimeout(proxBannerTimerRef.current) },[])

  const [gameTeamInvite,setGameTeamInvite]=useState(null)
  const [gameSentTo,setGameSentTo]=useState(null)
  const [gameNotif,setGameNotif]=useState(null) // {text, emoji}

  const headStartActive=!!headStartLeft&&headStartLeft>0

  const compassHeadingRef=useRef(null)
  const compassElRef=useRef(null)
  const compassAngleRef=useRef(null) // aktuell angezeigter Winkel (über 0°/360° fortgeführt)
  const [compassReady,setCompassReady]=useState(false)
  const [shrinkRadius,setShrinkRadius]=useState(null)

  const radarHeadingRef=useRef(0)
  const [radarHeadingActive,setRadarHeadingActive]=useState(false)

  const [tick,setTick]=useState(0)
  useEffect(()=>{ const iv=setInterval(()=>setTick(t=>t+1),15000); return ()=>clearInterval(iv) },[])

  const [countdownNow,setCountdownNow]=useState(()=>Date.now())
  useEffect(()=>{
    if(!showPlayers) return
    setCountdownNow(Date.now())
    const iv=setInterval(()=>setCountdownNow(Date.now()),1000)
    return ()=>clearInterval(iv)
  },[showPlayers])

  const {position:myPos,lastReceivedAt:myLastReceivedAt}=useLocation({
    lobbyId:id,playerId:myPlayer?.id,
    intervalSeconds:myPlayer?.role==='hunter'?(settings.gps_interval||30):(settings.runner_gps_interval||300),
    // Bei Geräte-Sperre nie GPS für die fremde Spieler-Zeile hochladen.
    enabled:!!myPlayer&&!blocked&&lobby?.status==='active',
  })

  // ── Derived ─────────────────────────────────────────────
  const isSpectator=myPlayer?.status==='eliminated'||myPlayer?.status==='caught'
  const effectiveRadius=shrinkRadius||settings.play_radius||0
  const outsideZone=!!(effectiveRadius>0&&settings.play_lat&&settings.play_lng&&myPos&&
    myPlayer?.status==='active'&&
    distanceMeters(myPos.latitude,myPos.longitude,settings.play_lat,settings.play_lng)>effectiveRadius)
  const spectatorBlinded=!!(isSpectator&&myPos&&players.some(p=>
    p.status==='active'&&p.id!==myPlayer?.id&&positions[p.id]&&
    distanceMeters(myPos.latitude,myPos.longitude,positions[p.id].latitude,positions[p.id].longitude)<SPECTATOR_PRIV_DIST
  ))

  // Runner, die noch aktiv laufen. Der gefangene selbst hat status 'caught'
  // und zählt hier NICHT mit – entscheidet, ob er der letzte Runner ist.
  const runnersStillActive=players.filter(p=>p.role==='runner'&&p.status==='active').length

  // Refs der neuesten Werte – für Realtime-Listener ohne Neubau
  const playersRef=useRef(players); playersRef.current=players
  const myPlayerRef=useRef(myPlayer); myPlayerRef.current=myPlayer
  const gameSentToRef=useRef(gameSentTo); gameSentToRef.current=gameSentTo

  // ── Geräte-Sperre ────────────────────────────────────────────
  // Ein Account = ein Gerät pro Lobby. Gehört die eigene lobby_players-Zeile
  // einem anderen Gerät, wird das Spiel komplett geblockt – Heartbeat,
  // Batterie und GPS-Upload auf der fremden Zeile unterbleiben.
  useEffect(()=>{
    if(!myPlayer?.id||blocked) return
    const did=getDeviceId()
    if(myPlayer.device_id&&myPlayer.device_id!==did){setBlocked(true);return}
    if(!myPlayer.device_id){
      // Legacy-Zeile (vor der Geräte-Sperre) → diesem Gerät zuordnen.
      supabase.from('lobby_players').update({device_id:did}).eq('id',myPlayer.id)
    }
  },[myPlayer?.id,blocked])

  // Nur beim Rejoin: bereits gefangene Spieler sollen den Schicksals-Dialog
  // erneut sehen, ohne dass die App sie dabei "festhängt".
  const autoOpenedFateRef=useRef(false)
  useEffect(()=>{ autoOpenedFateRef.current=false },[id])

  // ── Radar Heading ────────────────────────────────────────
  useEffect(()=>{
    if(settings.game_mode!=='short_range') return
    function onOrientation(e){
      const h=e.webkitCompassHeading!=null?e.webkitCompassHeading:e.absolute?(360-(e.alpha||0))%360:null
      if(h!=null){radarHeadingRef.current=h;setRadarHeadingActive(true)}
    }
    window.addEventListener('deviceorientationabsolute',onOrientation,true)
    window.addEventListener('deviceorientation',onOrientation,true)
    return ()=>{ window.removeEventListener('deviceorientationabsolute',onOrientation,true); window.removeEventListener('deviceorientation',onOrientation,true) }
  },[settings.game_mode])

  // ── Token ────────────────────────────────────────────────
  useEffect(()=>{
    supabase.auth.getSession().then(({data})=>{tokenRef.current=data.session?.access_token})
    const {data:{subscription}}=supabase.auth.onAuthStateChange((_,s)=>{tokenRef.current=s?.access_token})
    return ()=>subscription.unsubscribe()
  },[])

  // ── Karte ────────────────────────────────────────────────
  function initMap(styleUrl){
    if(!mapContainer.current||mapRef.current) return
    const map=new maplibregl.Map({container:mapContainer.current,style:styleUrl,center:[10,51.5],zoom:15,attributionControl:false})
    const resize=()=>{try{map.resize()}catch{}}
    requestAnimationFrame(resize)
    setTimeout(resize,180)
    let styleFailedOver=false
    map.on('load',()=>{setMapReady(true);resize()})
    // MapLibre reports style/source loading failures through `error` (there is
    // no `style.error` event). Without this fallback a failed style request
    // leaves only the map container's dark background visible.
    map.on('error',()=>{
      if(styleFailedOver||mapRef.current!==map) return
      const styles=getMapStyles()
      const next=mapStyleIdx.current+1
      if(next<styles.length){styleFailedOver=true;mapStyleIdx.current=next;try{map.remove()}catch{};mapRef.current=null;setMapReady(false);initMap(styles[next])}
    })

    // User-Interaktion tracken – verhindert auto-center beim manuellen Navigieren
    function onUserInteraction(){
      userPanningRef.current=true
      clearTimeout(panTimeoutRef.current)
      // Nach 8s Inaktivität wieder auto-centern
      panTimeoutRef.current=setTimeout(()=>{userPanningRef.current=false},8000)
    }
    map.on('dragstart',onUserInteraction)
    map.on('touchstart',onUserInteraction)
    map.on('wheel',onUserInteraction)
    map.on('zoomstart',(e)=>{ if(e.originalEvent) onUserInteraction() })

    mapRef.current=map

    // Beim Schwenken bleibt der Maßstab gleich. Halos nur beim Zoomen neu
    // vermessen, damit Pan-Frames keine synchronen Layout-Schreibvorgänge auslösen.
    map.on('zoom',()=>{
      Object.values(markersRef.current).forEach(m=>{
        if(!m?.halo||m.haloAccuracy==null||m.haloLat==null) return
        const r=metersToPx(map,m.haloLat,m.haloAccuracy)
        m.halo.style.width=(r*2)+'px';m.halo.style.height=(r*2)+'px'
      })
    })
  }

  function teardownMap(){
    clearTimeout(panTimeoutRef.current)
    Object.values(markersRef.current).forEach(({marker})=>{try{marker.remove()}catch{}})
    markersRef.current={}; try{mapRef.current?.remove()}catch{}; mapRef.current=null; setMapReady(false)
  }

  useEffect(()=>{
    initMap(getMapStyles()[0])
    return ()=>teardownMap()
  },[])

  // Theme-Wechsel (Settings / System) → Karte mit passendem Style neu bauen.
  // Kamera & Marker übernehmen sich selbst: der Marker-Effekt läuft über
  // mapReady neu, das Play-Area-Layer wird über settings wieder angelegt.
  useEffect(()=>{
    const onChange=()=>{
      if(!mapRef.current) return
      mapStyleIdx.current=0
      teardownMap()
      initMap(getMapStyles()[0])
    }
    window.addEventListener('shadowping-theme',onChange)
    return ()=>window.removeEventListener('shadowping-theme',onChange)
  },[])

  useEffect(()=>{
    if(!mapReady||!mapRef.current||!settings.play_lat||!settings.play_lng||!settings.play_radius) return
    const geo=createCircleGeoJSON(settings.play_lng,settings.play_lat,settings.play_radius)
    // Kreis klar als Blau lesbar – auch auf dem dunklen Map-Style (sonst
    // verschwindet der feine blaue Ring und der rote GPS-Halo dominiert).
    const areaColor=isDarkTheme()?'#60a5fa':'#3b82f6'
    try {
      if(mapRef.current.getSource('play-area')){mapRef.current.getSource('play-area').setData(geo)}
      else {
        mapRef.current.addSource('play-area',{type:'geojson',data:geo})
        mapRef.current.addLayer({id:'play-area-fill',type:'fill',source:'play-area',paint:{'fill-color':areaColor,'fill-opacity':0.1}})
        mapRef.current.addLayer({id:'play-area-casing',type:'line',source:'play-area',paint:{'line-color':'#ffffff','line-opacity':0.6,'line-width':7,'line-dasharray':[4,4]}})
        mapRef.current.addLayer({id:'play-area-line',type:'line',source:'play-area',paint:{'line-color':areaColor,'line-width':4,'line-dasharray':[4,4]}})
        const r=settings.play_radius/111000
        mapRef.current.fitBounds([[settings.play_lng-r,settings.play_lat-r],[settings.play_lng+r,settings.play_lat+r]],{padding:40,duration:800})
      }
    } catch{}
  },[mapReady,settings.play_lat,settings.play_lng,settings.play_radius])

  // Eigene Position zentrieren – NUR wenn User nicht manuell navigiert.
  // Wichtig: aktuelle Zoom-Stufe beibehalten statt auf 16 zu springen,
  // sonst werden Pings beim manuellen Zoomen zurückspringen.
  useEffect(()=>{
    if(!myPos||!mapRef.current||userPanningRef.current) return
    mapRef.current.easeTo({center:[myPos.longitude,myPos.latitude],zoom:mapRef.current.getZoom(),duration:350})
  },[myPos?.latitude,myPos?.longitude])

  // ── Load + Realtime ──────────────────────────────────────
  useEffect(()=>{
    if(!id||!user) return
    loadAll()
    const ch=supabase.channel(`game-${id}`)
      .on('postgres_changes',{event:'*',schema:'public',table:'lobbies',filter:`id=eq.${id}`},({new:u})=>{if(u) setLobby(u)})
      .on('postgres_changes',{event:'*',schema:'public',table:'lobby_settings',filter:`lobby_id=eq.${id}`},({new:u})=>{if(u) setRawSettings(u)})
      .on('postgres_changes',{event:'*',schema:'public',table:'lobby_players',filter:`lobby_id=eq.${id}`},async()=>{
        const pl=await loadLobbyPlayers(id)
        if(pl){setPlayers(pl);setMyPlayer(pl.find(p=>p.user_id===user?.id)||null)}
      })
      .on('postgres_changes',{event:'*',schema:'public',table:'player_positions',filter:`lobby_id=eq.${id}`},({new:p})=>{if(p) setPositions(prev=>({...prev,[p.player_id]:p}))})
      // ── Game Events Listener für Benachrichtigungen ──────
      // Andere Spieler werden sonst NICHT benachrichtigt wenn jemand gefangen wird,
      // weil die lokale Notifs.*-Funktion nur auf dem Gerät des Auslösers läuft.
      .on('postgres_changes',{event:'INSERT',schema:'public',table:'game_events',filter:`lobby_id=eq.${id}`},({new:ev})=>{
        if(!ev) return
        const translate=tRef.current
        const me=myPlayerRef.current
        const others=playersRef.current

        if(ev.event_type==='player_caught'){
          if(ev.target_id===me?.id){
            // Ich wurde gefangen → eigene, dringende Benachrichtigung
            Notifs.youAreCaught(translate('notif.youCaught.title'),translate('notif.youCaught.body'))
          } else if(ev.actor_id!==me?.id){
            // Jemand anderes wurde gefangen → alle anderen informieren
            setGameNotif({emoji:'🎯',text:translate('game.notif.caught')})
            setTimeout(()=>setGameNotif(null),4000)
            const name=others.find(p=>p.id===ev.target_id)?.display_name
            Notifs.caught(translate('notif.caught.title'),translate('notif.caught.body',{name:name||translate('game.player')}),`caught-${ev.id}`)
          }
          // Der Hunter selbst (actor_id===me) löst in submitCode bereits
          // Notifs.caught aus – hier NICHT erneut.
        }
        if(ev.event_type==='game_ended'){
          const reason=ev.metadata?.reason
          Notifs.gameEnded(translate('notif.end.title'),reason==='all_caught'?translate('notif.end.hunters.win'):reason==='time_limit'?translate('notif.end.runners.win'):translate('notif.end.over'))
        }
        if(ev.event_type==='team_invite'&&ev.metadata?.target_player_id===me?.id){
          const sender=others.find(p=>p.id===ev.actor_id)
          setGameTeamInvite({fromId:ev.actor_id,fromName:sender?.display_name||translate('lobby.someone'),teamId:ev.metadata?.team_id})
        }
        if(ev.event_type==='team_invite_canceled'&&ev.metadata?.target_player_id===me?.id) setGameTeamInvite(null)
        if(ev.event_type==='team_invite_accepted'&&ev.actor_id===gameSentToRef.current) setGameSentTo(null)
        if(ev.event_type==='team_invite_declined'&&ev.actor_id===gameSentToRef.current) setGameSentTo(null)
      })
      .subscribe()
    return ()=>supabase.removeChannel(ch)
  },[id,user?.id])

  useEffect(()=>{if(lobby?.status==='finished') navigate(`/results/${id}`,{replace:true})},[lobby?.status])

  // Offline beim Verlassen
  useEffect(()=>{
    if(blocked||!myPlayer?.id) return
    const pid=myPlayer.id
    const go=()=>fetch(`${import.meta.env.VITE_SUPABASE_URL}/rest/v1/lobby_players?id=eq.${pid}`,{method:'PATCH',headers:{'Content-Type':'application/json','apikey':import.meta.env.VITE_SUPABASE_ANON_KEY,'Authorization':`Bearer ${tokenRef.current}`,'Prefer':'return=minimal'},body:JSON.stringify({is_online:false}),keepalive:true})
    window.addEventListener('beforeunload',go)
    return ()=>{window.removeEventListener('beforeunload',go);supabase.from('lobby_players').update({is_online:false}).eq('id',pid)}
  },[myPlayer?.id,blocked])

  // ── Marker ───────────────────────────────────────────────
  useEffect(()=>{
    if(!mapRef.current||!mapReady) return
    const visible=getVisiblePositions()
    Object.entries(visible).forEach(([pid,pos])=>{
      const player=players.find(p=>p.id===pid)
      if(!player||(player.status!=='active'&&!isSpectator)){
        if(markersRef.current[pid]){try{markersRef.current[pid].marker.remove()}catch{};delete markersRef.current[pid]};return
      }
      const color=markerColor(player,myPlayer),isMe=player.id===myPlayer?.id,size=isMe?44:38
      const staleSec=secondsSince(pos?.recorded_at)
      const ivSec=player.role==='hunter'?(settings.gps_interval||30):(settings.runner_gps_interval||300)
      const isStale=!isMe&&(staleSec===null||staleSec>Math.max(90,ivSec*2.5))
      const accuracy=pos?.accuracy||0
      const prev=markersRef.current[pid]

      // Ungenaue Fixes verwerfen (kein Straßen-Sprung): gilt auch für den
      // eigenen Marker. Sonst können GPS-Updates mit schlechter Genauigkeit
      // beim Zoomen wie ein springender Punkt wirken.
      const moveTo=(accuracy<=ACCURACY_MAX||!prev?.good)?[pos.longitude,pos.latitude]:null
      if(!moveTo){
        prev.haloAccuracy=accuracy;prev.haloLat=pos.latitude
        prev.el.style.opacity=isStale?'0.4':'1'
        return
      }

      if(prev){
        prev.marker.setLngLat(moveTo)
        const el=prev.el
        el.style.background=color;el.style.width=size+'px';el.style.height=size+'px';el.style.opacity=isStale?'0.4':'1'
        if(prev.halo){
          prev.halo.style.background=color+'33'
          prev.haloAccuracy=accuracy;prev.haloLat=pos.latitude
          const r=metersToPx(mapRef.current,pos.latitude,accuracy)
          prev.halo.style.width=(r*2)+'px';prev.halo.style.height=(r*2)+'px'
        }
        prev.good=prev.good||accuracy<=ACCURACY_MAX
      } else {
        const el=document.createElement('div')
        el.style.cssText=`width:${size}px;height:${size}px;background:${color};border:3px solid white;border-radius:50%;box-shadow:0 2px 10px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:900;color:white;font-family:-apple-system,sans-serif;opacity:${isStale?'.4':'1'};position:relative;`
        el.textContent=(player.display_name||'?')[0].toUpperCase()
        const lbl=document.createElement('div')
        lbl.style.cssText=`position:absolute;top:calc(100% + 4px);left:50%;transform:translateX(-50%);background:rgba(15,23,42,.85);color:white;font-size:10px;font-weight:700;padding:2px 6px;border-radius:6px;white-space:nowrap;pointer-events:none;`
        lbl.textContent=player.display_name||'?'
        el.appendChild(lbl)
        // Genauigkeits-Halo: transparenter Kreis hinter dem Ping, Radius = GPS-Genauigkeit
        const halo=document.createElement('div')
        halo.style.cssText='position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);border-radius:50%;background:'+color+'33;pointer-events:none;z-index:-1;'
        el.appendChild(halo)
        const r=metersToPx(mapRef.current,pos.latitude,accuracy)
        halo.style.width=(r*2)+'px';halo.style.height=(r*2)+'px'
        markersRef.current[pid]={marker:new maplibregl.Marker({element:el,anchor:'center'}).setLngLat(moveTo).addTo(mapRef.current),el,halo,haloAccuracy:accuracy,haloLat:pos.latitude,good:accuracy<=ACCURACY_MAX}
      }
    })
    Object.keys(markersRef.current).forEach(pid=>{if(!visible[pid]){try{markersRef.current[pid].marker.remove()}catch{};delete markersRef.current[pid]}})
  },[positions,players,myPlayer,mapReady,rawSettings,headStartActive,tick,spectatorBlinded])

  // ── Näherungs-Warnungen ──────────────────────────────────
  // Banner ist transient: Es erscheint 4s lang, wenn ein Hunter in
  // einen eingestellten Schwellwert eintaucht, und blendet sich dann
  // aus. Eine neue Meldung gibt es erst wieder, wenn sich der Hunter
  // entfernt hat und erneut in die Reichweite kommt.
  useEffect(()=>{
    const thresholds=[...new Set((settings.proximity_thresholds||[]).map(Number).filter(value=>Number.isFinite(value)&&value>0))].sort((a,b)=>a-b)
    const configKey=`${id}:${myPlayer?.id||''}:${myPlayer?.role||''}:${thresholds.join(',')}`
    if(proximityConfigRef.current!==configKey){
      proximityConfigRef.current=configKey
      notifiedThresholdsRef.current.clear()
      proximityPrevRef.current=null
    }
    if(!myPos||myPlayer?.role!=='runner'||myPlayer?.status!=='active'||isSpectator||!thresholds.length){
      proximityPrevRef.current=null
      notifiedThresholdsRef.current.clear()
      setProxAlert(null)
      return
    }
    let closest=null
    const now=Date.now()
    const hunterMaxAge=Math.max(90,(Number(settings.gps_interval)||30)*3)*1000
    players.filter(p=>p.role==='hunter'&&p.status==='active').forEach(h=>{
      const hPos=positions[h.id];if(!hPos) return
      const recordedAt=Date.parse(hPos.recorded_at||'')
      if(!Number.isFinite(recordedAt)||now-recordedAt>hunterMaxAge) return
      const dist=distanceMeters(myPos.latitude,myPos.longitude,hPos.latitude,hPos.longitude)
      if(closest===null||dist<closest) closest=dist
    })
    if(closest===null){
      // No current hunter fix means we cannot know whether a threshold was
      // crossed. Start a fresh baseline when live positions resume.
      proximityPrevRef.current=null
      notifiedThresholdsRef.current.clear()
      setProxAlert(null)
      return
    }
    const fireOnce=(threshold)=>{
      setProxAlert({distance:Math.round(closest)})
      if(proxBannerTimerRef.current) clearTimeout(proxBannerTimerRef.current)
      proxBannerTimerRef.current=setTimeout(()=>setProxAlert(null),4000)
      Notifs.hunterNearby(tRef.current('notif.hunter.title'),tRef.current('notif.hunter.body',{meters:Math.round(closest)}),`proximity-${id}-${threshold}-${now}`)
    }
    if(proximityPrevRef.current===null){
      proximityPrevRef.current=closest
      // Beim (Re-)Join: Hunter schon in Reichweite → einmalig melden.
      const inside=thresholds.filter(thr=>closest<=thr)
      if(inside.length){
        inside.forEach(thr=>notifiedThresholdsRef.current.add(thr))
        fireOnce(inside[0])
      }
      return
    }
    const prevClosest=proximityPrevRef.current;proximityPrevRef.current=closest
    let lowestCrossed=null
    thresholds.forEach(thr=>{
      const already=notifiedThresholdsRef.current.has(thr)
      const wasOutside=prevClosest>thr,isInside=closest<=thr
      if(wasOutside&&isInside&&!already){
        notifiedThresholdsRef.current.add(thr)
        // Mehrere gekreuzte Grenzwerte in einem Update → nur den kleinsten melden.
        if(lowestCrossed===null||thr<lowestCrossed) lowestCrossed=thr
      }
      else if(!isInside&&already){notifiedThresholdsRef.current.delete(thr)}
    })
    if(lowestCrossed!==null) fireOnce(lowestCrossed)
  },[id,positions,myPos,players,settings.proximity_thresholds,settings.gps_interval,myPlayer?.id,myPlayer?.role,myPlayer?.status,isSpectator])

  // ── Wake Lock ────────────────────────────────────────────
  useEffect(()=>{
    if(!('wakeLock' in navigator)) return
    let wl=null
    async function acquire(){try{wl=await navigator.wakeLock.request('screen')}catch{}}
    acquire()
    const onVisible=()=>{if(document.visibilityState==='visible') acquire()}
    document.addEventListener('visibilitychange',onVisible)
    return ()=>{document.removeEventListener('visibilitychange',onVisible);wl?.release().catch(()=>{})}
  },[])

  // ── Heartbeat + sofortige Online-Markierung ──────────────
  useEffect(()=>{
    if(blocked||!myPlayer?.id) return
    // Sofort online setzen (nicht erst nach 15s)
    supabase.from('lobby_players').update({is_online:true}).eq('id',myPlayer.id)
    const iv=setInterval(()=>supabase.from('lobby_players').update({is_online:true}).eq('id',myPlayer.id),15000)
    return ()=>clearInterval(iv)
  },[myPlayer?.id,blocked])

  // ── Kopfstart ────────────────────────────────────────────
  useEffect(()=>{
    if(!settings.head_start_enabled||!lobby?.updated_at){setHeadStartLeft(null);return}
    const startMs=new Date(lobby.updated_at).getTime(),durMs=(settings.head_start_seconds||120)*1000
    const tick=()=>setHeadStartLeft(Math.max(0,durMs-(Date.now()-startMs)))
    tick();const iv=setInterval(tick,1000);return ()=>clearInterval(iv)
  },[settings.head_start_enabled,settings.head_start_seconds,lobby?.updated_at])

  // ── Kompass ──────────────────────────────────────────────
  useEffect(()=>{
    if(!settings.compass_enabled||!myPos) return
    function onOrientation(e){
      const heading=e.webkitCompassHeading!=null?e.webkitCompassHeading:e.absolute?(360-(e.alpha||0))%360:null
      if(heading!=null) compassHeadingRef.current=heading
      let tLat=null,tLng=null
      if(myPlayer?.role==='hunter'){
        const t=players.find(p=>p.role==='runner'&&p.status==='active'&&positions[p.id])
        if(t){tLat=positions[t.id]?.latitude;tLng=positions[t.id]?.longitude}
      } else {
        let min=Infinity;players.filter(p=>p.role==='hunter'&&p.status==='active').forEach(h=>{
          const hp=positions[h.id];if(!hp) return
          const d=distanceMeters(myPos.latitude,myPos.longitude,hp.latitude,hp.longitude)
          if(d<min){min=d;tLat=hp.latitude;tLng=hp.longitude}
        })
      }
      if(tLat!=null&&compassHeadingRef.current!=null){
        const raw=(bearing(myPos.latitude,myPos.longitude,tLat,tLng)-compassHeadingRef.current+360)%360
        const prev=compassAngleRef.current
        // Kürzester Weg über die 0°/360°-Grenze – sonst dreht der Pfeil rückwärts
        const next=prev==null?raw:prev+((((raw-prev+540)%360)-180))
        compassAngleRef.current=next
        // Direkt auf dem Element setzen (kein 60Hz-Re-Render der ganzen Game-Komponente)
        if(compassElRef.current) compassElRef.current.style.transform=`rotate(${next}deg)`
        setCompassReady(true)
      } else setCompassReady(false)
    }
    window.addEventListener('deviceorientationabsolute',onOrientation,true)
    window.addEventListener('deviceorientation',onOrientation,true)
    return ()=>{window.removeEventListener('deviceorientationabsolute',onOrientation,true);window.removeEventListener('deviceorientation',onOrientation,true)}
  },[settings.compass_enabled,myPos,players,positions,myPlayer?.role])

  // ── Schrumpfzone ─────────────────────────────────────────
  useEffect(()=>{
    if(!settings.shrink_zone_enabled||!lobby?.updated_at||!settings.play_lat){setShrinkRadius(null);return}
    const maxR=settings.play_radius||500,minR=settings.shrink_min_radius||30
    const durMs=(settings.shrink_duration_minutes||20)*60*1000,startMs=new Date(lobby.updated_at).getTime()
    function tick(){
      const elapsed=Math.min(Date.now()-startMs,durMs)
      const cur=Math.max(minR,maxR-(maxR-minR)*(elapsed/durMs));setShrinkRadius(cur)
      try{mapRef.current?.getSource('play-area')?.setData(createCircleGeoJSON(settings.play_lng,settings.play_lat,cur))}catch{}
    }
    tick();const iv=setInterval(tick,5000);return ()=>clearInterval(iv)
  },[settings.shrink_zone_enabled,settings.shrink_duration_minutes,settings.shrink_min_radius,settings.play_radius,settings.play_lat,settings.play_lng,lobby?.updated_at])

  // ── Akku ─────────────────────────────────────────────────
  useEffect(()=>{
    if(blocked||!myPlayer?.id||!navigator.getBattery) return
    let bat=null
    const update=()=>{if(!bat) return;const lvl=Math.round(bat.level*100);supabase.from('lobby_players').update({battery_level:lvl,battery_charging:bat.charging}).eq('id',myPlayer.id)}
    navigator.getBattery().then(b=>{bat=b;update();b.addEventListener('levelchange',update);b.addEventListener('chargingchange',update)}).catch(()=>{})
    return ()=>{if(bat){bat.removeEventListener('levelchange',update);bat.removeEventListener('chargingchange',update)}}
  },[myPlayer?.id,blocked])

  // ── Data ─────────────────────────────────────────────────
  async function loadAll(){
    try {
      const [{data:l},{data:s}]=await Promise.all([
        supabase.from('lobbies').select('*').eq('id',id).single(),
        supabase.from('lobby_settings').select('*').eq('lobby_id',id).maybeSingle(),
      ])
      setLobby(l)
      if(s){setRawSettings(s)}else{const {data:c}=await supabase.from('lobby_settings').upsert({lobby_id:id},{onConflict:'lobby_id'}).select().single();if(c) setRawSettings(c)}
      const [pl,{data:pos}]=await Promise.all([
        loadLobbyPlayers(id),
        supabase.from('player_positions').select('*').eq('lobby_id',id),
      ])
      setPlayers(pl||[]);setMyPlayer((pl||[]).find(p=>p.user_id===user?.id)||null)
      const posMap={};(pos||[]).forEach(p=>{posMap[p.player_id]=p});setPositions(posMap)
    } finally {setLoading(false)}
  }

  function canSeePlayerPosition(player){
    if(!myPlayer||!player) return false
    if(isSpectator) return !spectatorBlinded
    if(player.id===myPlayer.id) return true
    if(settings.all_see_all) return true
    if(myPlayer.role==='hunter'&&settings.hunter_sees_runners&&player.role==='runner') return true
    if(myPlayer.role==='runner'&&player.role==='hunter'&&settings.runners_see_hunter) return true
    if(myPlayer.role==='runner'&&player.role==='runner'&&settings.runners_see_runners) return true
    return !!(myPlayer.team&&player.team===myPlayer.team&&player.role===myPlayer.role)
  }

  function getVisiblePositions(){
    if(!myPlayer) return {}
    if(isSpectator){
      if(spectatorBlinded) return {}
      const r={};Object.entries(positions).forEach(([pid,pos])=>{r[pid]=pos});return r
    }
    const result={}
    Object.entries(positions).forEach(([pid,pos])=>{
      const p=players.find(pl=>pl.id===pid);if(!p) return
      if(canSeePlayerPosition(p)) result[pid]=pos
    })
    return result
  }

  async function handleLeave(){
    await supabase.from('lobby_players').update({is_online:false}).eq('id',myPlayer?.id)
    navigate('/dashboard',{replace:true})
  }
  const endGame = useCallback(async (reason) => {
    await supabase.from('lobbies').update({status:'finished'}).eq('id',id)
    await supabase.from('game_events').insert({lobby_id:id,event_type:'game_ended',metadata:{reason}})
    // Die gameEnded-Benachrichtigung wird über den Realtime-Listener
    // (game_events INSERT) ausgelöst – auch für alle anderen Spieler.
  }, [id])

  // ── Fang-System ──────────────────────────────────────────
  async function iGotCaught(){
    setCapLoading(true)
    const code=generateCode(),expires=new Date(Date.now()+(settings.catch_timeout||60)*1000).toISOString()
    const {data:row,error}=await supabase.from('capture_codes').insert({lobby_id:id,runner_id:myPlayer.id,code,status:'pending',expires_at:expires}).select().single()
    if(error||!row){setCapError(t('game.capture.err.generic'));setCapLoading(false);return}
    setMyCode(code);setCodeExpiry(new Date(expires));setPendingCodeId(row.id);setCodeStatus('pending')
    setCaptureMode('runner');setShowCapture(true);setCapLoading(false)
  }
  useEffect(()=>{
    if(!pendingCodeId||codeStatus!=='pending') return
    async function checkCode(){
      const {data}=await supabase.from('capture_codes').select('status,expires_at').eq('id',pendingCodeId).maybeSingle()
      if(!data) return
      if(data.status==='claimed'){setCodeStatus('claimed');setCaughtDlg(true)}
      else if(new Date(data.expires_at)<new Date()){setCodeStatus('expired')}
    }
    checkCode();const iv=setInterval(checkCode,2000);return ()=>clearInterval(iv)
  },[pendingCodeId,codeStatus])

  // Rejoin: War der Spieler gefangen, ohne den Schicksals-Dialog abzuschließen
  // (z.B. App geschlossen), den Dialog wieder zeigen – sonst hängt er in
  // status 'caught' ohne Entscheidungsmöglichkeit fest.
  useEffect(()=>{
    if(!myPlayer||loading) return
    if(myPlayer.status==='caught'&&!pendingCodeId&&!autoOpenedFateRef.current){
      autoOpenedFateRef.current=true
      setCaptureMode('runner');setCodeStatus('claimed');setCaughtDlg(true);setShowCapture(true)
    }
  },[myPlayer,loading,pendingCodeId])

  function iCaughtSomeone(){if(headStartActive) return;setCaptureMode('hunter');setHunterInput('');setCapError('');setShowCapture(true)}

  function closeHunterScan(){
    if(hunterScanRef.current){clearInterval(hunterScanRef.current);hunterScanRef.current=null}
    if(hunterStreamRef.current){hunterStreamRef.current.getTracks().forEach(t=>t.stop());hunterStreamRef.current=null}
    setShowHunterScan(false)
  }
  useEffect(()=>{
    if(!showHunterScan) return
    let cancelled=false
    async function setup(){
      try {
        const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}})
        if(cancelled){stream.getTracks().forEach(t=>t.stop());return}
        hunterStreamRef.current=stream
        if(hunterVideoRef.current){hunterVideoRef.current.srcObject=stream;await hunterVideoRef.current.play().catch(()=>{})}
        if(!('BarcodeDetector' in window)){setCapError(t('game.capture.qr.unsupported'));closeHunterScan();return}
        const detector=new window.BarcodeDetector({formats:['qr_code']})
        hunterScanRef.current=setInterval(async()=>{
          if(!hunterVideoRef.current||hunterVideoRef.current.readyState<2) return
          try {
            const codes=await detector.detect(hunterVideoRef.current)
            if(!codes.length) return
            const raw=codes[0].rawValue.trim().toUpperCase()
            if(/^[A-Z0-9]{6}$/.test(raw)){setHunterInput(raw);closeHunterScan()}
          } catch {}
        },400)
      } catch {
        if(!cancelled){setCapError(t('game.capture.cam.denied'));setShowHunterScan(false)}
      }
    }
    setup()
    return ()=>{cancelled=true;if(hunterScanRef.current){clearInterval(hunterScanRef.current);hunterScanRef.current=null};if(hunterStreamRef.current){hunterStreamRef.current.getTracks().forEach(t=>t.stop());hunterStreamRef.current=null}}
  },[showHunterScan])

  async function submitCode(){
    // Authz-Guard: nur echte Hunter dürfen Fang-Codes einlösen (Defense-in-Depth;
    // die eigentliche Grenze bleibt die RLS-Policy auf capture_codes).
    if (!myPlayer || myPlayer.role !== 'hunter') { setCapError(t('game.capture.err.not.hunter')); return }
    const code=hunterInput.trim().toUpperCase()
    if(code.length!==6){setCapError(t('game.capture.code.hint'));return}
    setCapLoading(true);setCapError('')
    const {data:row,error:lookupError}=await supabase.from('capture_codes').select('*,lobby_players!capture_codes_runner_id_fkey(*)').eq('lobby_id',id).eq('code',code).eq('status','pending').gt('expires_at',new Date().toISOString()).maybeSingle()
    if(lookupError){setCapError(t('game.capture.err.generic'));setCapLoading(false);return}
    if(!row){setCapError(t('game.capture.invalid'));setCapLoading(false);return}
    // Atomisch beanspruchen: nur der erste Hunter gewinnt. Zwei Hunter,
    // die denselben Code gleichzeitig einreichen, können sonst doppelte
    // game_events erzeugen und den Runner doppelt fangen.
    const {data:claim,error:claimError}=await supabase.from('capture_codes').update({status:'claimed',hunter_id:myPlayer.id}).eq('id',row.id).eq('status','pending').select().maybeSingle()
    if(claimError){setCapError(t('game.capture.err.generic'));setCapLoading(false);return}
    if(!claim){setCapError(t('game.capture.used'));setCapLoading(false);return}
    const {error:caughtError}=await supabase.from('lobby_players').update({status:'caught'}).eq('id',row.runner_id)
    if(caughtError){
      await supabase.from('capture_codes').update({status:'pending',hunter_id:null}).eq('id',row.id).eq('hunter_id',myPlayer.id)
      setCapError(t('game.capture.err.generic'));setCapLoading(false);return
    }
    const {error:eventError}=await supabase.from('game_events').insert({lobby_id:id,event_type:'player_caught',actor_id:myPlayer.id,target_id:row.runner_id})
    if(eventError){
      await supabase.from('lobby_players').update({status:'active'}).eq('id',row.runner_id).eq('status','caught')
      await supabase.from('capture_codes').update({status:'pending',hunter_id:null}).eq('id',row.id).eq('hunter_id',myPlayer.id)
      setCapError(t('game.capture.err.generic'));setCapLoading(false);return
    }
    Notifs.caught(t('notif.caught.title'),t('notif.caught.body',{name:row.lobby_players?.display_name||t('game.player')}),`caught-${row.id}`)
    setShowCapture(false);setCapLoading(false)
  }

  async function chooseFate(becomeHunter){
    // Nur gefangene Runner dürfen ihre Rolle wechseln (sonst beliebig zu Hunter).
    if (!myPlayer || myPlayer.status !== 'caught') return
    const {error:roleError}=await supabase.from('lobby_players').update({role:becomeHunter?'hunter':'runner',status:becomeHunter?'active':'eliminated'}).eq('id',myPlayer.id).eq('status','caught')
    if(roleError){setCapError(t('game.capture.err.generic'));return}
    const {error:eventError}=await supabase.from('game_events').insert({lobby_id:id,event_type:becomeHunter?'role_switched':'player_eliminated',actor_id:myPlayer.id})
    if(eventError){
      await supabase.from('lobby_players').update({role:myPlayer.role,status:'caught'}).eq('id',myPlayer.id).eq('status',becomeHunter?'active':'eliminated')
      setCapError(t('game.capture.err.generic'));return
    }
    setCaughtDlg(false);setShowCapture(false);setMyCode(null);setPendingCodeId(null);setCodeStatus('pending')
    const {data:active,error:activeError}=await supabase.from('lobby_players').select('id').eq('lobby_id',id).eq('role','runner').eq('status','active')
    if(activeError){console.error('[Game] Runner-Status konnte nicht geprüft werden:',activeError.message);return}
    if(!active?.length) await endGame('all_caught')
  }

  function closeCapture(){
    setShowCapture(false);setCaptureMode(null);setMyCode(null);setCaughtDlg(false);setPendingCodeId(null);setCodeStatus('pending')
  }

  async function sendGameTeamInvite(targetPlayer){
    if(!myPlayer||targetPlayer.id===myPlayer.id||myPlayer.role!==targetPlayer.role||myPlayer.team||targetPlayer.team) return
    const teamId=[myPlayer.id,targetPlayer.id].sort().join('-').slice(0,20)
    await supabase.from('game_events').insert({lobby_id:id,event_type:'team_invite',actor_id:myPlayer.id,metadata:{target_player_id:targetPlayer.id,team_id:teamId}})
    setGameSentTo(targetPlayer.id)
  }
  async function cancelGameTeamInvite(){
    if(!gameSentTo) return
    await supabase.from('game_events').insert({lobby_id:id,event_type:'team_invite_canceled',actor_id:myPlayer.id,metadata:{target_player_id:gameSentTo}})
    setGameSentTo(null)
  }
  async function acceptGameTeamInvite(){
    if(!gameTeamInvite||!myPlayer) return
    const ids=[myPlayer.id,players.find(p=>p.id===gameTeamInvite.fromId)?.id].filter(Boolean)
    await supabase.from('lobby_players').update({team:gameTeamInvite.teamId}).in('id',ids)
    await supabase.from('game_events').insert({lobby_id:id,event_type:'team_invite_accepted',actor_id:myPlayer.id,metadata:{team_id:gameTeamInvite.teamId}})
    setGameTeamInvite(null)
  }
  async function declineGameTeamInvite(){
    if(!gameTeamInvite||!myPlayer) return
    await supabase.from('game_events').insert({lobby_id:id,event_type:'team_invite_declined',actor_id:myPlayer.id})
    setGameTeamInvite(null)
  }
  async function leaveGameTeam(){await supabase.from('lobby_players').update({team:null}).eq('id',myPlayer.id)}

  const activeHunters=players.filter(p=>p.role==='hunter'&&p.status==='active')
  const activeRunners=players.filter(p=>p.role==='runner'&&p.status==='active')
  const isHost=lobby?.host_id===user?.id

  if(blocked) return (
    <div className="min-h-screen dvh-100 flex flex-col items-center justify-center px-6 gap-4 text-center" style={{background:'var(--md-background)'}}>
      <div className="w-14 h-14 rounded-2xl flex items-center justify-center text-3xl" style={{background:'var(--md-error-container)'}}>📵</div>
      <p className="m3-body-large" style={{color:'var(--md-on-surface)'}}>{t('common.device.other')}</p>
      <button onClick={()=>navigate('/dashboard')} className="m3-btn m3-btn-filled">{t('common.back')}</button>
    </div>
  )

  return (
    <div className="game-screen game-screen-fullscreen relative w-full select-none" style={{overflow:'hidden'}}>
      {settings.game_mode==='short_range'?(
        <RadarView
          myPos={myPos}
          visiblePositions={getVisiblePositions()}
          players={players}
          myPlayer={myPlayer}
          headingActive={radarHeadingActive}
          headingRef={radarHeadingRef}
          maxRadius={settings.play_radius>0?settings.play_radius:300}
          noiseEnabled={settings.radar_noise_enabled}
          noiseStrength={settings.radar_noise_strength}
          movementSignalEnabled={settings.radar_movement_signal_enabled}
          movementSignalMode={settings.radar_movement_signal_mode}
          movementStrength={settings.radar_movement_strength}
        />
      ):(
        <div ref={mapContainer} className="absolute inset-0" style={{position:'absolute',inset:0,background:'var(--md-background)'}}/>
      )}

      {loading&&(
        <div className="absolute inset-0 z-50 flex items-center justify-center" style={{background:'var(--md-surface)'}}>
          <div className="w-8 h-8 border-2 border-t-transparent rounded-full animate-spin" style={{borderColor:'var(--md-primary)'}}/>
        </div>
      )}

      {!loading&&isSpectator&&(
        <div className="absolute z-30 left-0 right-0 flex justify-center pointer-events-none" style={{top:'calc(env(safe-area-inset-top,0px) + 60px)'}}>
          <div className="rounded-2xl px-5 py-2.5 text-center" style={{background:spectatorBlinded?'rgba(185,28,28,0.92)':'rgba(15,23,42,0.85)'}}>
            {spectatorBlinded?(
              <><p className="text-white font-bold text-sm">{t('game.blinded')}</p><p className="text-white/60 text-xs">{t('game.blinded.sub')}</p></>
            ):(
              <><p className="text-white font-bold text-sm">{t('game.spectator')}</p><p className="text-white/60 text-xs">{t('game.spectator.sub')}</p></>
            )}
          </div>
        </div>
      )}

      {!loading&&outsideZone&&settings.zone_exit_alert!==false&&(
        <div className="absolute inset-0 z-40 flex flex-col items-center justify-center anim-fade" style={{background:'rgba(185,28,28,0.94)'}}>
          <div className="text-center px-8">
            <div className="text-7xl mb-6 anim-alert-pulse">⚠️</div>
            <h2 className="text-3xl font-black text-white mb-3">{t('game.outside.title')}</h2>
            <p className="text-red-200 text-lg mb-8">{t('game.outside.sub')}</p>
            <div className="bg-white/20 rounded-2xl px-6 py-4 inline-block">
              <p className="text-white font-bold text-sm">{t('game.outside.dist',{dist:settings.play_lat&&settings.play_lng&&myPos?formatDistance(distanceMeters(myPos.latitude,myPos.longitude,settings.play_lat,settings.play_lng)):'–'})}</p>
              <p className="text-red-200 text-xs mt-1">{t('game.outside.max',{dist:formatDistance(effectiveRadius)})}</p>
            </div>
          </div>
        </div>
      )}

      {!loading&&(
        <>
          {/* HEADER – position:fixed damit iOS-Scroll es nicht versteckt */}
          <div className="fixed top-0 left-0 right-0 z-20" style={{paddingTop:'env(safe-area-inset-top,0px)'}}>
            <div className="flex items-center justify-between px-3 py-2.5 border-b" style={{background:'var(--md-surface)',borderColor:'var(--md-outline-variant)'}}>
              <button onClick={handleLeave} className="flex items-center gap-1.5 bg-red-500 text-white px-3.5 py-2 rounded-xl active:scale-95 transition-transform">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12"/></svg>
                <span className="text-xs font-black">{t('game.leave')}</span>
              </button>
              <div className="flex items-center gap-2">
                <span className="m3-title-small font-black" style={{color:'var(--md-on-surface)'}}>ShadowPing</span>
                <GameClock updatedAt={lobby?.updated_at} timeLimit={settings.time_limit}
                  isHost={lobby?.host_id===user?.id} onEnd={endGame}/>
              </div>
              <button onClick={()=>setShowPlayers(true)} className="w-9 h-9 rounded-xl flex items-center justify-center active:opacity-70" style={{background:'var(--md-surface-container)'}}>
                <svg className="w-5 h-5 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"/></svg>
              </button>
            </div>
          </div>

          {/* Stats – unter dem fixed header */}
          <div className="fixed z-10 left-3 flex items-center gap-2" style={{top:'calc(env(safe-area-inset-top,0px) + 58px)'}}>
            <div className="rounded-xl px-3 py-1.5 flex items-center gap-2 shadow-sm" style={{background:'var(--md-surface-container-low)'}}>
              <span className="text-xs font-black" style={{color:'var(--md-error)'}}>🎯 {activeHunters.length}</span>
              <div className="w-px h-3" style={{background:'var(--md-outline-variant)'}}/>
              <span className="text-xs font-black" style={{color:'var(--md-primary)'}}>🏃 {activeRunners.length}</span>
            </div>
          </div>

          {/* Re-Center Button – erscheint nach User-Interaktion */}
          <button
            onClick={()=>{
              if(!myPos||!mapRef.current) return
              userPanningRef.current=false
              clearTimeout(panTimeoutRef.current)
              mapRef.current.easeTo({center:[myPos.longitude,myPos.latitude],zoom:16,duration:350})
            }}
            className="fixed z-10 right-3 rounded-full w-11 h-11 flex items-center justify-center shadow-lg border text-lg"
            style={{bottom:'calc(env(safe-area-inset-bottom,0px) + 100px)',background:'var(--md-surface)',borderColor:'var(--md-outline-variant)'}}>
            📍
          </button>

          {/* Banners */}
          <div className="fixed left-0 right-0 z-20 px-4 flex flex-col items-center gap-2 pointer-events-none" style={{top:'calc(env(safe-area-inset-top,0px) + 104px)'}}>
            {headStartActive&&<div className="bg-gray-900 text-white px-5 py-2.5 rounded-2xl shadow-lg text-sm font-bold anim-banner">{t('game.headstart.banner',{time:formatTime(headStartLeft)})}</div>}
            {proxAlert&&!outsideZone&&<div className="bg-orange-500 text-white px-5 py-2.5 rounded-2xl shadow-lg text-sm font-bold anim-banner">{t('game.proximity',{dist:proxAlert.distance})}</div>}
            {gameNotif&&<div className="bg-gray-900 text-white px-5 py-2.5 rounded-2xl shadow-lg text-sm font-bold anim-banner">{gameNotif.emoji} {gameNotif.text}</div>}
          </div>

          {/* Kompass */}
          {settings.compass_enabled&&settings.game_mode!=='short_range'&&compassReady&&(
            <div className="fixed z-20 flex flex-col items-center" style={{top:'calc(env(safe-area-inset-top,0px) + 60px)',right:'16px'}}>
              <div ref={compassElRef} className="w-14 h-14 rounded-full shadow-lg flex items-center justify-center border" style={{background:'var(--md-surface-container)',borderColor:'var(--md-outline-variant)',transition:'transform 180ms ease-out'}}>
                <svg width="28" height="28" viewBox="0 0 28 28">
                  <polygon points="14,2 18,18 14,15 10,18" fill={myPlayer?.role==='hunter'?'#ef4444':'#f97316'}/>
                  <polygon points="14,26 18,10 14,13 10,10" fill="#94a3b8"/>
                </svg>
              </div>
            </div>
          )}

          {/* BOTTOM BAR – fixed mit dvh-safe-area */}
          <div className="fixed bottom-0 left-0 right-0 z-20 border-t" style={{background:'var(--md-surface)',borderColor:'var(--md-outline-variant)',paddingBottom:'max(env(safe-area-inset-bottom,0px),12px)'}}>
            <div className="px-4 pt-3 pb-1 flex gap-3">
              {myPlayer?.role==='hunter'&&myPlayer?.status==='active'&&(
                <button onClick={iCaughtSomeone} disabled={headStartActive} className="flex-1 py-4 bg-red-500 text-white rounded-2xl font-black text-xl shadow-md active:scale-95 transition-transform disabled:opacity-40">
                  {headStartActive?t('game.headstart',{time:formatTime(headStartLeft)}):t('game.catch')}
                </button>
              )}
              {myPlayer?.role==='runner'&&myPlayer?.status==='active'&&(
                <button onClick={iGotCaught} disabled={capLoading} className="flex-1 py-4 bg-blue-500 text-white rounded-2xl font-bold text-lg shadow-md active:scale-95 transition-transform disabled:opacity-60">
                  {capLoading?'…':t('game.caught')}
                </button>
              )}
              {isSpectator&&(
                <button onClick={handleLeave} className="flex-1 py-3.5 rounded-2xl font-semibold text-sm" style={{background:'var(--md-surface-container)',color:'var(--md-on-surface-variant)'}}>{t('game.leave')}</button>
              )}
              {isHost&&(
                <button onClick={()=>{if(confirm(t('game.end.host'))) endGame('host_ended')}} className="w-14 h-14 rounded-2xl flex items-center justify-center flex-shrink-0 active:opacity-70 text-xl" style={{background:'var(--md-surface-container)'}}>{t('game.end.btn')}</button>
              )}
            </div>
          </div>

          {/* Spielerliste */}
          {showPlayers&&(
            <div className="fixed inset-0 bg-black/40 z-30 anim-fade" onClick={()=>setShowPlayers(false)}>
              <div className="absolute bottom-0 left-0 right-0 rounded-t-3xl max-h-dvh-70 overflow-y-auto anim-sheet" style={{background:'var(--md-surface)',paddingBottom:'max(env(safe-area-inset-bottom,0px),16px)'}} onClick={e=>e.stopPropagation()}>
                <div className="px-5 py-4 border-b flex items-center justify-between sticky top-0" style={{background:'var(--md-surface)',borderColor:'var(--md-outline-variant)'}}>
                  <h3 className="m3-title-medium" style={{color:'var(--md-on-surface)'}}>{t('game.players')}</h3>
                  <button onClick={()=>setShowPlayers(false)} className="w-7 h-7 rounded-full flex items-center justify-center" style={{background:'var(--md-surface-container)',color:'var(--md-on-surface-variant)'}}>✕</button>
                </div>
                <div className="p-3 space-y-1.5">
                  {isSpectator&&spectatorBlinded?(
                    <div className="py-10 text-center">
                      <p className="text-3xl mb-2">🕶️</p>
                      <p className="font-bold text-sm" style={{color:'var(--md-on-surface)'}}>{t('game.players.hidden')}</p>
                      <p className="text-xs text-gray-400 mt-1">{t('game.players.hidden.sub')}</p>
                    </div>
                  ):players.map(p=>{
                    const positionVisible=canSeePlayerPosition(p)
                    const pPos=positionVisible?positions[p.id]:null
                    const dist=pPos&&myPos&&p.id!==myPlayer?.id?distanceMeters(myPos.latitude,myPos.longitude,pPos.latitude,pPos.longitude):null
                    const staleSec=p.status==='active'?secondsSince(positions[p.id]?.recorded_at):0
                    const ivSec=p.role==='hunter'?(settings.gps_interval||30):(settings.runner_gps_interval||300)
                    const isStale=p.status==='active'&&(staleSec===null||staleSec>Math.max(90,ivSec*2.5))
                    const isMe=p.user_id===user?.id
                    const lastReceivedAt=isMe&&myLastReceivedAt!==undefined?myLastReceivedAt:pPos?.last_received_at
                    const canInvite=!isMe&&myPlayer?.role===p.role&&!myPlayer?.team&&!p.team&&p.status==='active'&&!isSpectator
                    return (
                      <div key={p.id} className="flex items-center gap-3 px-3 py-3 rounded-2xl" style={{opacity:p.status!=='active'?0.45:1}}>
                        <div className={`w-9 h-9 rounded-full flex items-center justify-center text-white text-sm font-black flex-shrink-0 ${p.role==='hunter'?'bg-red-500':'bg-blue-500'}`}>{(p.display_name||'?')[0].toUpperCase()}</div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <p className="font-bold text-sm truncate" style={{color:'var(--md-on-surface)'}}>{p.display_name}</p>
                            {isMe&&<span className="m3-label-small" style={{color:'var(--md-on-surface-variant)'}}>{t('lobby.you')}</span>}
                          </div>
                          <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                            <p className={`text-xs ${isStale?'text-amber-500 font-semibold':'text-gray-400'}`}>
                              {isStale?(staleSec===null?t('game.no.signal'):t('game.no.signal.duration',{min:Math.round(staleSec/60)})):p.status==='caught'?t('game.status.caught'):p.status==='eliminated'?t('game.status.eliminated'):p.role==='hunter'?t('game.status.hunter'):t('game.status.runner')}
                            </p>
                            {p.status==='active'&&positionVisible&&(
                              <LocationSendCountdown lastReceivedAt={lastReceivedAt} intervalSeconds={ivSec} now={countdownNow} lang={lang}/>
                            )}
                            {p.team&&<span className="inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 rounded-full bg-blue-100 text-blue-700"><span className="w-2 h-2 rounded-full flex-shrink-0" style={{background:teamColor(p.team)}}/>👥 {p.team===myPlayer?.team?t('lobby.team.your'):t('lobby.team')}{isMe&&<button onClick={leaveGameTeam} className="ml-1 text-blue-400">×</button>}</span>}
                            <BatteryIcon level={p.battery_level} charging={p.battery_charging}/>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 flex-shrink-0">
                          {dist!==null&&<span className="text-xs font-bold text-gray-400">{formatDistance(dist)}</span>}
                          {canInvite&&(gameSentTo===p.id?<button onClick={cancelGameTeamInvite} className="text-xs px-2 py-1 rounded-full bg-gray-100 text-gray-500 font-medium" title={t('lobby.team.cancel')}>{t('lobby.team.cancel')}</button>:<button onClick={()=>{sendGameTeamInvite(p);setShowPlayers(false)}} className="text-xs px-2.5 py-1.5 rounded-full bg-blue-50 text-blue-600 font-semibold border border-blue-200">🤝</button>)}
                          <div className={`w-2 h-2 rounded-full ${isOnline(p)?'bg-green-400':'bg-gray-200'}`}/>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Capture Panel */}
          {showCapture&&(
            <div className="fixed inset-0 bg-black/50 z-40 flex items-end anim-fade">
              <div className="w-full rounded-t-3xl p-6 overflow-y-auto anim-sheet max-h-dvh-85" style={{background:'var(--md-surface)',paddingBottom:'max(env(safe-area-inset-bottom,0px),24px)'}}>
                <div className="flex items-center justify-between mb-4">
                  <h3 className="m3-title-large" style={{color:'var(--md-on-surface)'}}>{captureMode==='runner'?t('game.capture.title.runner'):t('game.capture.title.hunter')}</h3>
                  {/* Im Schicksals-Dialog (Hunter werden/Ausscheiden/letzter Runner) KEIN ✕ –
                      sonst verlässt man ihn ohne Wahl und es gibt kein Replay. */}
                  {captureMode==='runner'&&codeStatus==='claimed'&&caughtDlg
                    ? <div className="w-8 h-8"/>
                    : <button onClick={closeCapture} className="w-8 h-8 rounded-full flex items-center justify-center" style={{background:'var(--md-surface-container)',color:'var(--md-on-surface-variant)'}}>✕</button>}
                </div>

                {captureMode==='runner'&&myCode&&codeStatus==='pending'&&(
                  <div className="text-center">
                    <p className="text-sm mb-3" style={{color:'var(--md-on-surface-variant)'}}>{t('game.capture.show')}</p>
                    <div className="mx-auto w-44 h-44 rounded-2xl p-2 mb-3 border-2" style={{background:'var(--md-surface-container-high)',borderColor:'var(--md-outline-variant)'}}>
                      {myQr
                        ? <img src={myQr} alt="QR" className="w-full h-full rounded-xl"/>
                        : <div className="w-full h-full rounded-xl flex items-center justify-center" style={{background:'var(--md-surface-container)'}}>…</div>}
                    </div>
                    <div className="border-2 rounded-2xl py-3 mb-3" style={{background:'var(--md-surface-container)',borderColor:'var(--md-outline-variant)'}}>
                      <p className="font-mono text-4xl font-black tracking-widest" style={{color:'var(--md-on-surface)'}}>{myCode}</p>
                    </div>
                    <p className="text-xs mb-3" style={{color:'var(--md-on-surface-variant)'}}>{t('game.capture.expiry',{time:codeExpiry?.toLocaleTimeString(lang==='de'?'de-DE':'en-US',{hour:'2-digit',minute:'2-digit',second:'2-digit'})})}</p>
                    <div className="flex items-center justify-center gap-2 py-3 rounded-2xl mb-3" style={{background:'var(--md-primary-container)'}}>
                      <div className="w-4 h-4 border-2 border-t-transparent rounded-full animate-spin" style={{borderColor:'var(--md-primary)'}}/>
                      <span className="text-sm font-semibold" style={{color:'var(--md-on-primary-container)'}}>{t('game.capture.wait')}</span>
                    </div>
                    <button onClick={()=>{setShowCapture(false);setCaptureMode(null);setMyCode(null);setPendingCodeId(null)}} className="w-full py-3 rounded-2xl font-semibold" style={{background:'var(--md-surface-container)',color:'var(--md-on-surface-variant)'}}>{t('game.capture.cancel')}</button>
                  </div>
                )}

                {captureMode==='runner'&&codeStatus==='expired'&&(
                  <div className="text-center">
                    <p className="text-4xl mb-3">⏱️</p>
                    <p className="font-bold mb-1" style={{color:'var(--md-on-surface)'}}>{t('game.capture.expired.title')}</p>
                    <p className="text-gray-400 text-sm mb-5">{t('game.capture.expired.sub')}</p>
                    <button onClick={()=>{setShowCapture(false);setCaptureMode(null);setMyCode(null);setPendingCodeId(null)}} className="w-full py-3.5 bg-gray-900 text-white rounded-2xl font-bold">{t('game.capture.close')}</button>
                  </div>
                )}

                {captureMode==='runner'&&codeStatus==='claimed'&&caughtDlg&&(
                  <div className="space-y-3">
                    <p className="text-sm text-center mb-2" style={{color:'var(--md-on-surface-variant)'}}>{t('game.capture.fate.q')}</p>
                    {capError&&<div role="alert" className="rounded-xl px-4 py-2" style={{background:'var(--md-error-container)'}}><p className="text-sm text-center" style={{color:'var(--md-on-error-container)'}}>{capError}</p></div>}
                    {/* "Hunter werden" nur, wenn noch andere Runner aktiv laufen.
                        runnersStillActive zählt den Gefangenen (status 'caught') NICHT. */}
                    {runnersStillActive>0&&(
                      <button onClick={()=>chooseFate(true)} className="w-full py-4 bg-red-500 text-white rounded-2xl font-bold text-lg">{t('game.capture.hunter')}</button>
                    )}
                    <button onClick={()=>chooseFate(false)} className="w-full py-4 rounded-2xl font-bold" style={{background:'var(--md-surface-container)',color:'var(--md-on-surface-variant)'}}>
                      {runnersStillActive===0?t('game.capture.last'):t('game.capture.eliminate')}
                    </button>
                  </div>
                )}

                {captureMode==='hunter'&&(
                  <div>
                    <p className="text-sm mb-3" style={{color:'var(--md-on-surface-variant)'}}>{t('game.capture.enter')}</p>
                    <button onClick={()=>{setCapError('');setShowHunterScan(true)}} className="w-full py-3.5 mb-3 rounded-2xl font-bold flex items-center justify-center gap-2" style={{background:'var(--md-surface-container)',color:'var(--md-on-surface)'}}>
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 16v.01M8 12H4m4 0v4m0-4V8m0 0H4m4 0V4m0 4h4M4 8V4h4M4 16v4h4v-4H4zm12-8h4v4h-4V8zm0 8h4v-2h-4v2z"/></svg>
                      {t('game.capture.scan')}
                    </button>
                    <div className="flex items-center gap-3 mb-3">
                      <div className="flex-1 h-px bg-gray-200"/><span className="text-xs text-gray-400">{t('game.capture.or')}</span><div className="flex-1 h-px bg-gray-200"/>
                    </div>
                    <input type="text" placeholder={t('game.capture.code')} value={hunterInput} onChange={e=>setHunterInput(e.target.value.toUpperCase())} maxLength={6} autoCapitalize="characters" className="w-full px-4 py-4 border rounded-2xl text-2xl font-mono tracking-widest text-center focus:outline-none focus:ring-2 focus:ring-blue-500 mb-3" style={{background:'var(--md-surface-container-high)',borderColor:'var(--md-outline-variant)',color:'var(--md-on-surface)'}}/>
                    {capError&&<div className="rounded-xl px-4 py-2 mb-3" style={{background:'var(--md-error-container)'}}><p className="text-sm text-center" style={{color:'var(--md-on-error-container)'}}>{capError}</p></div>}
                    <button onClick={submitCode} disabled={capLoading||hunterInput.length!==6} className="w-full py-4 bg-red-500 text-white rounded-2xl font-black text-xl disabled:opacity-40 active:scale-95 transition-transform">
                      {capLoading?t('game.capture.checking'):t('game.capture.submit')}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {showHunterScan&&(
            <div className="fixed inset-0 bg-black z-[60] flex flex-col anim-fade" style={{paddingTop:'env(safe-area-inset-top,0px)'}}>
              <div className="flex items-center justify-between px-4 py-4">
                <span className="text-white font-semibold">{t('game.capture.scan')}</span>
                <button onClick={closeHunterScan} className="w-9 h-9 bg-white/20 rounded-full flex items-center justify-center text-white">✕</button>
              </div>
              <div className="flex-1 relative">
                <video ref={hunterVideoRef} className="w-full h-full object-cover" playsInline muted/>
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="w-60 h-60 relative">
                    <div className="absolute top-0 left-0 w-10 h-10 border-t-4 border-l-4 border-white rounded-tl-2xl"/>
                    <div className="absolute top-0 right-0 w-10 h-10 border-t-4 border-r-4 border-white rounded-tr-2xl"/>
                    <div className="absolute bottom-0 left-0 w-10 h-10 border-b-4 border-l-4 border-white rounded-bl-2xl"/>
                    <div className="absolute bottom-0 right-0 w-10 h-10 border-b-4 border-r-4 border-white rounded-br-2xl"/>
                  </div>
                </div>
              </div>
              <div className="px-6 py-6 text-center" style={{paddingBottom:'max(env(safe-area-inset-bottom,0px),24px)'}}>
                <p className="text-white/60 text-sm">{capError||t('game.capture.aim')}</p>
              </div>
            </div>
          )}

          {gameTeamInvite&&(
            <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center px-6 anim-fade">
              <div className="rounded-3xl p-6 max-w-xs w-full shadow-2xl text-center anim-pop relative" style={{background:'var(--md-surface)'}}>
                <button onClick={declineGameTeamInvite} className="absolute top-3 right-3 w-8 h-8 flex items-center justify-center rounded-full opacity-60 active:opacity-100" style={{color:'var(--md-on-surface-variant)'}} aria-label="schließen">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path strokeLinecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
                </button>
                <p className="text-4xl mb-3">🤝</p>
                <h3 className="font-black text-lg mb-1" style={{color:'var(--md-on-surface)'}}>{t('lobby.team.invite.title')}</h3>
                <p className="text-sm mb-6" style={{color:'var(--md-on-surface-variant)'}}><strong>{gameTeamInvite.fromName}</strong> {t('lobby.team.invite.wants')}</p>
                <div className="flex gap-3">
                  <button onClick={declineGameTeamInvite} className="flex-1 py-3 rounded-2xl font-semibold text-sm" style={{background:'var(--md-surface-container)',color:'var(--md-on-surface-variant)'}}>{t('lobby.team.decline')}</button>
                  <button onClick={acceptGameTeamInvite} className="flex-1 py-3 rounded-2xl font-bold text-sm" style={{background:'var(--md-primary)',color:'var(--md-on-primary)'}}>{t('lobby.team.accept')}</button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
