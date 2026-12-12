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

    // Serve SPA HTML for all other routes (single-page app pattern)
    // This replaces the failed fetch('dist/index.html') call
    const spaHtml = `<!DOCTYPE html>
<html lang="de">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" content="#0f172a" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-title" content="ShadowPing" />
    <link rel="manifest" href="/manifest.json" />
    <link rel="icon" href="/icon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/icon-180.png" />
    <title>ShadowPing – GPS-Fangspiel</title>
    <meta name="description" content="ShadowPing – GPS tag game with friends" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/assets/index.js"></script>
  </body>
</html>`

    return new Response(spaHtml, {
      headers: {
        'Content-Type': 'text/html',
        'Cache-Control': 'public, max-age=31536000',
        ...corsHeaders
      }
    })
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
      { headers: { 'Content-Type': 'application/json', ...corsHeaders } }
    )
  }

  if (path === 'notify') {
    return new Response(
      JSON.stringify({ status: 'broadcast_queued' }),
      { headers: { 'Content-Type': 'application/json', ...corsHeaders } }
    )
  }

  return new Response('Not Found', { status: 404, headers: corsHeaders })
}