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

    // Realtime game traffic uses Supabase Realtime. Do not maintain a second,
    // inconsistent WebSocket broadcast path in this Worker.
    if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      return new Response('Realtime is provided by Supabase Realtime', {
        status: 501,
        headers: corsHeaders,
      })
    }

    // API routes
    if (url.pathname.startsWith('/api/')) {
      return handleAPI(request, url)
    }

    // APKs are release artifacts, not Worker static assets.
    if (url.pathname === '/shadowping.apk') {
      return Response.redirect(
        'https://github.com/tammo2701/shadowping_android/releases',
        302,
      )
    }

    // Serve static assets via ASSETS binding
    if (url.pathname.startsWith('/assets/') ||
        url.pathname.startsWith('/manifest') || 
        url.pathname.startsWith('/icon') ||
        url.pathname.startsWith('/favicon') ||
        url.pathname.startsWith('/robots') ||
        url.pathname.startsWith('/sw.js') ||
        url.pathname.startsWith('/google') ||
        url.pathname === '/icon.svg' ||
        url.pathname === '/icon-180.png' ||
        url.pathname === '/icon-512.png' ||
        url.pathname === '/icon-maskable.svg') {
      
      // Use the ASSETS binding to serve static files
      if (env.ASSETS) {
        const assetResponse = await env.ASSETS.fetch(request)
        if (assetResponse.ok) {
          const newResponse = new Response(assetResponse.body, assetResponse)
          newResponse.headers.set('Cache-Control', 'public, max-age=31536000')
          return newResponse
        }
      }
      
      // Fallback: try direct fetch (for local dev)
      try {
        const assetUrl = new URL(url.pathname, request.url)
        const response = await fetch(assetUrl, {
          headers: { 'Cache-Control': 'public, max-age=31536000' }
        })
        if (response.ok) {
          const newResponse = new Response(response.body, response)
          newResponse.headers.set('Cache-Control', 'public, max-age=31536000')
          return newResponse
        }
      } catch (e) {
        // Fall through to 404
      }
      
      return new Response('Not Found', { status: 404 })
    }

    // SPA fallback: serve the actual Vite-generated index.html so routes such
    // as /auth and /join/:code reference the hashed production bundles.
    if (!env.ASSETS) {
      return new Response('Assets binding is not configured', { status: 500 })
    }

    const indexRequest = new Request(new URL('/index.html', request.url), {
      headers: request.headers,
    })
    const indexResponse = await env.ASSETS.fetch(indexRequest)
    if (!indexResponse.ok) {
      return new Response('Not Found', { status: 404, headers: corsHeaders })
    }

    const response = new Response(indexResponse.body, indexResponse)
    response.headers.set('Content-Type', 'text/html; charset=utf-8')
    response.headers.set('Cache-Control', 'no-cache')
    for (const [key, value] of Object.entries(corsHeaders)) {
      response.headers.set(key, value)
    }
    return response
  }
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