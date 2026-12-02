// 라이엇 계정 하나의 '모스트 3 챔피언 + 랭크/최근 전적'을 한 번에 모아 돌려줍니다.
// 사용하는 현행 엔드포인트 (2025년 기준):
//   ACCOUNT-V1           asia  /riot/account/v1/accounts/by-riot-id/{gameName}/{tagLine}
//   SUMMONER-V4          kr    /lol/summoner/v4/summoners/by-puuid/{puuid}
//   LEAGUE-V4            kr    /lol/league/v4/entries/by-puuid/{puuid}
//   CHAMPION-MASTERY-V4  kr    /lol/champion-mastery/v4/champion-masteries/by-puuid/{puuid}/top?count=3
//   MATCH-V5             asia  /lol/match/v5/matches/by-puuid/{puuid}/ids, /matches/{matchId}
const RIOT_API_KEY = process.env.RIOT_API_KEY;

const ACCOUNT_API = 'https://asia.api.riotgames.com/riot/account/v1';
const SUMMONER_API = 'https://kr.api.riotgames.com/lol/summoner/v4';
const LEAGUE_API = 'https://kr.api.riotgames.com/lol/league/v4';
const MASTERY_API = 'https://kr.api.riotgames.com/lol/champion-mastery/v4';
const MATCH_API = 'https://asia.api.riotgames.com/lol/match/v5';

const DEFAULT_GAME_COUNT = 20;
const MAX_GAME_COUNT = 100;
// 같은 계정을 반복 조회해도 Riot 호출 한도를 낭비하지 않도록 10분 캐시
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;

const cache = new Map();

class RiotHttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

async function riotFetch(url, { optional = false } = {}) {
    const resp = await fetch(url, { headers: { 'X-Riot-Token': RIOT_API_KEY } });

    if (resp.ok) return resp.json();

    if (resp.status === 404) {
        // 랭크/숙련도/전적이 없는 계정은 정상 케이스이므로 optional이면 null
        if (optional) return null;
        throw new RiotHttpError(404, '소환사를 찾을 수 없습니다. 게임명과 태그를 확인해주세요.');
    }

    if (resp.status === 429) {
        throw new RiotHttpError(429, 'API 호출 한도 초과. 잠시 후 다시 시도해주세요.');
    }

    if (resp.status === 401 || resp.status === 403) {
        console.error(`Riot API key rejected (${resp.status})`);
        throw new RiotHttpError(403, 'Riot API 키가 유효하지 않거나 만료되었습니다. (24시간마다 갱신 필요)');
    }

    const body = await resp.json().catch(() => ({}));
    throw new RiotHttpError(resp.status, body?.status?.message || `Riot API 오류 (${resp.status})`);
}

// 경기 상세는 경기 수만큼 호출되므로 동시성을 제한해 Riot 한도를 지킵니다.
// 도중에 429를 만나면 남은 경기는 건너뛰고 partial로 알려줍니다.
async function fetchMatchDetails(matchIds, puuid, limit = 6) {
    const results = new Array(matchIds.length).fill(null);
    let cursor = 0;
    let rateLimited = false;

    const worker = async () => {
        while (cursor < matchIds.length && !rateLimited) {
            const index = cursor++;
            try {
                const game = await riotFetch(
                    `${MATCH_API}/matches/${encodeURIComponent(matchIds[index])}`,
                    { optional: true }
                );
                const me = game?.info?.participants?.find(p => p.puuid === puuid);
                if (!me) continue;
                results[index] = {
                    matchId: matchIds[index],
                    championId: me.championId ?? null,
                    championName: me.championName || null,
                    win: !!me.win,
                    kills: me.kills || 0,
                    deaths: me.deaths || 0,
                    assists: me.assists || 0,
                    cs: (me.totalMinionsKilled || 0) + (me.neutralMinionsKilled || 0),
                    queueId: game?.info?.queueId ?? null,
                    durationSec: game?.info?.gameDuration || 0,
                };
            } catch (error) {
                if (error instanceof RiotHttpError && error.status === 429) {
                    rateLimited = true;
                    console.error('Riot rate limit hit while loading match details');
                } else {
                    console.error('Match detail error:', error?.message || error);
                }
            }
        }
    };

    await Promise.all(Array.from({ length: Math.min(limit, matchIds.length) }, worker));
    return { games: results.filter(Boolean), partial: rateLimited };
}

function findQueue(entries, queueType) {
    if (!Array.isArray(entries)) return null;
    const entry = entries.find(e => e.queueType === queueType);
    if (!entry || !entry.tier) return null;
    return {
        queueType: entry.queueType,
        tier: entry.tier,
        rank: entry.rank || null,
        leaguePoints: entry.leaguePoints || 0,
        wins: entry.wins || 0,
        losses: entry.losses || 0,
    };
}

function summarizeRecentGames(games) {
    const wins = games.filter(g => g.win).length;
    const avg = (numbers) => numbers.length
        ? numbers.reduce((sum, n) => sum + n, 0) / numbers.length
        : null;

    const totals = games.reduce((acc, g) => {
        acc.kills += g.kills;
        acc.deaths += g.deaths;
        acc.assists += g.assists;
        return acc;
    }, { kills: 0, deaths: 0, assists: 0 });

    return {
        games: games.length,
        wins,
        losses: games.length - wins,
        winRate: games.length ? wins / games.length : null,
        avgKda: avg(games.map(g => (g.kills + g.assists) / Math.max(1, g.deaths))),
        totalKills: totals.kills,
        totalDeaths: totals.deaths,
        totalAssists: totals.assists,
        totalKda: (totals.kills + totals.assists) / Math.max(1, totals.deaths),
        avgCs: avg(games.map(g => g.cs)),
        list: games,
    };
}

export default async function handler(req, res) {
    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

    const { gameName, tagLine, puuid: requestedPuuid, count } = req.body || {};
    const parsedCount = Number.parseInt(count, 10);
    const gameCount = Number.isFinite(parsedCount)
        ? Math.min(MAX_GAME_COUNT, Math.max(1, parsedCount))
        : DEFAULT_GAME_COUNT;
    if (!requestedPuuid && (!gameName || !tagLine)) {
        return res.status(400).json({ error: '게임명#태그 또는 puuid가 필요합니다.' });
    }

    if (!RIOT_API_KEY) {
        console.error('RIOT_API_KEY is not set');
        return res.status(500).json({ error: 'RIOT_API_KEY가 설정되지 않았습니다.' });
    }

    try {
        let account;
        if (requestedPuuid) {
            account = await riotFetch(
                `${ACCOUNT_API}/accounts/by-puuid/${encodeURIComponent(requestedPuuid)}`,
                { optional: true }
            );
            if (!account) account = { puuid: requestedPuuid };
        } else {
            account = await riotFetch(
                `${ACCOUNT_API}/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`
            );
        }

        const { puuid } = account;

        const cacheKey = `${puuid}:${gameCount}`;
        const cached = cache.get(cacheKey);
        if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
            return res.status(200).json({ ...cached.data, cached: true });
        }

        // 서로 독립적인 조회는 병렬로 (랭크/숙련도/전적이 없는 계정은 null로 떨어짐)
        const [summoner, leagueEntries, masteries, matchIds] = await Promise.all([
            riotFetch(`${SUMMONER_API}/summoners/by-puuid/${encodeURIComponent(puuid)}`, { optional: true }),
            riotFetch(`${LEAGUE_API}/entries/by-puuid/${encodeURIComponent(puuid)}`, { optional: true }),
            riotFetch(`${MASTERY_API}/champion-masteries/by-puuid/${encodeURIComponent(puuid)}/top?count=3`, { optional: true }),
            riotFetch(`${MATCH_API}/matches/by-puuid/${encodeURIComponent(puuid)}/ids?start=0&count=${gameCount}`, { optional: true }),
        ]);

        const { games: recentGames, partial } = await fetchMatchDetails(
            Array.isArray(matchIds) ? matchIds : [],
            puuid
        );

        const data = {
            profile: {
                puuid,
                gameName: account.gameName || gameName || null,
                tagLine: account.tagLine || tagLine || null,
                summonerLevel: summoner?.summonerLevel ?? null,
                profileIconId: summoner?.profileIconId ?? null,
                solo: findQueue(leagueEntries, 'RANKED_SOLO_5x5'),
                flex: findQueue(leagueEntries, 'RANKED_FLEX_SR'),
                topChampions: (Array.isArray(masteries) ? masteries : []).map(m => ({
                    championId: m.championId,
                    level: m.championLevel || 0,
                    points: m.championPoints || 0,
                    lastPlayedAt: m.lastPlayTime || null,
                })),
                recent: { ...summarizeRecentGames(recentGames), partial },
            },
        };

        cache.set(cacheKey, { at: Date.now(), data });
        if (cache.size > CACHE_MAX_ENTRIES) {
            const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
            if (oldest) cache.delete(oldest[0]);
        }

        return res.status(200).json(data);
    } catch (error) {
        const status = error instanceof RiotHttpError ? error.status : 502;
        console.error('Profile lookup error:', error);
        return res.status(status).json({ error: error.message || '서버 오류가 발생했습니다.' });
    }
}
