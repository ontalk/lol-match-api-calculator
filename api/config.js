export default async function handler(req, res) {
  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Return only public configuration (no secret keys)
  // IMPORTANT: SUPABASE_ANON_KEY (role=anon) is REQUIRED for client-side connections.
  // SUPABASE_SERVICE_ROLE_KEY bypasses RLS and must never reach the browser, so it is
  // deliberately NOT used as a fallback.
  const supabaseUrl = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;

  if (!supabaseUrl || !anonKey) {
    console.error('❌ SUPABASE_URL / SUPABASE_ANON_KEY is not set in Vercel Environment Variables!');
    console.error('   Add SUPABASE_ANON_KEY (the key with "role=anon" in the JWT) to the Vercel dashboard.');
    return res.status(500).json({
      error: 'Supabase 공개 설정(SUPABASE_URL, SUPABASE_ANON_KEY)이 서버에 없습니다.',
    });
  }

  return res.status(200).json({
    supabaseUrl,
    supabaseAnonKey: anonKey,
  });
}
