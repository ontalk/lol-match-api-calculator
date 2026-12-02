// 라이엇 최신 규격: 구형(by-summoner) 대신 신형(by-puuid) 주소를 사용합니다.
// (by-summoner 엔드포인트는 2025-06-20 라이엇에서 제거됨)
const RANK_API = 'https://kr.api.riotgames.com/lol/league/v4/entries/by-puuid';

export default async function handler(req, res) {
    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

    // 프론트엔드에서 보낸 puuid를 받습니다.
    const { puuid } = req.body || {};
    if (!puuid) return res.status(400).json({ error: 'puuid가 없습니다.' });

    const apiKey = process.env.RIOT_API_KEY;
    if (!apiKey) {
        console.error('RIOT_API_KEY is not set');
        return res.status(500).json({ error: 'RIOT_API_KEY가 설정되지 않았습니다.' });
    }

    try {
        const rankResp = await fetch(`${RANK_API}/${encodeURIComponent(puuid)}`, {
            headers: { 'X-Riot-Token': apiKey }
        });

        if (rankResp.status === 429) {
            return res.status(429).json({ error: 'API 호출 한도 초과. 잠시 후 다시 시도해주세요.' });
        }

        if (rankResp.status === 401 || rankResp.status === 403) {
            console.error(`Riot API key rejected (${rankResp.status})`);
            return res.status(403).json({ error: 'Riot API 키가 유효하지 않거나 만료되었습니다. (24시간마다 갱신 필요)' });
        }

        if (rankResp.status === 404) {
            return res.status(404).json({ error: '해당 puuid의 랭크 정보를 찾을 수 없습니다.' });
        }

        if (!rankResp.ok) {
            throw new Error(`Rank API Error: ${rankResp.status}`);
        }

        const rankData = await rankResp.json();

        // 랭크 기록이 없는 계정은 200 + 빈 배열 (프론트에서 언랭크 처리)
        return res.status(200).json({ rank: Array.isArray(rankData) ? rankData : [] });
    } catch (error) {
        console.error('Rank API Error:', error);
        return res.status(502).json({ error: error.message });
    }
}
