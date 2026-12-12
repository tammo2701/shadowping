export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const origin = request.headers.get('origin') || '*'

    // CORS headers for all responses
    const corsHeaders = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    }

    // Handle preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders })
    }

    // WebSocket upgrade request
    if (request.headers.get('upgrade') === 'websocket') {
      return handleWebSocket(request)
    }

    // API routes
    if (url.pathname.startsWith('/api/')) {
      return handleAPI(request, url)
    }

    // Serve static assets from dist
    if (url.pathname === '/') {
      return fetch('dist/index.html', { headers: { 'Cache-Control': 'public, max-age=31536000' } })
    }

    // Serve static files
    const filePath = url.pathname === '/dist' ? 'dist/index.html' : `dist${url.pathname}`
    const allowedExt = ['.js', '.css', '.html', '.svg', '.png', '.jpg', '.ico', '.wasm', '.json']

    const ext = filePath.slice(filePath.lastIndexOf('.'))
    if (!allowedExt.includes(ext)) {
      return new Response('Not Found', { status: 404, headers: corsHeaders })
    }

    try {
      const response = await fetch(filePath, {
        headers: { 'Cache-Control': 'public, max-age=31536000' }
      })
      const newResponse = new Response(response.body, response)
      newResponse.headers.headers.forEach((value, key) => {
        if (key.toLowerCase().startsWith('cache-control')) newResponse.headers.set(key, value)
      })
      newResponse.headers.set('Access-Control-Allow-Origin', origin)
      return newResponse
    } catch {
      return new Response('Not Found', { status: 404, headers: corsHeaders })
    }
  }
}

const websocketClients = new Set()

function handleWebSocket(request) {
  const { socket } = request.headers.get('connection') || ''
  
  const [client, server] = Object.fromEntries(
    Object.entries(WebSocketPair()).map(([k, v]) => [k, v])
  )

  server.accept()

  websocketClients.add(client)

  client.addEventListener('message', (event) => {
    const data = event.data
    for (const other of websocketClients) {
      if (other !== client && other.readyState === other.OPEN) {
        other.send(data)
      }
    }
  })

  client.addEventListener('close', () => {
    websocketClients.delete(client)
  })

  return new Response(null, {
    status: 101,
    headers: {
      'connection': 'upgrade',
      'upgrade': 'websocket'
    }
  })
}

function handleAPI(request, url) {
  const path = url.pathname.replace('/api/', '')
  
  const corsHeaders = { 'Access-Control-Allow-Origin': '*' }

  if (path === 'status') {
    return new Response(
      JSON.stringify({ status: 'ok', host: 'shadowping.twils.de' }),
      { 
        headers: { 
          'Content-Type': 'application/json',
          ...corsHeaders 
        } 
      }
    )
  }

  if (path === 'notify') {
    // Handle notification broadcast via WebSocket
    return new Response(
      JSON.stringify({ status: 'broadcast_queued' }),
      { 
        headers: { 
          'Content-Type': 'application/json',
          ...corsHeaders 
        } 
      }
    )
  }

  return new Response('Not Found', { status: 404, headers: corsHeaders })
}