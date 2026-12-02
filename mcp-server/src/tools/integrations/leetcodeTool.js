import { emitToolStep, resolveTargetUsername } from '../../toolHelpers.js';

const LEETCODE_GRAPHQL = 'https://leetcode.com/graphql';
const lcCache = new Map();
const CACHE_TTL_MS = 2 * 60 * 1000;

async function lcQuery(query, variables = {}) {
  const cacheKey = JSON.stringify({ query, variables });
  const cached = lcCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    await emitToolStep('Using cached LeetCode GraphQL response...');
    return cached.data;
  }

  await emitToolStep('Sending POST request to LeetCode GraphQL API (leetcode.com/graphql)...');
  const res = await fetch(LEETCODE_GRAPHQL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Referer: 'https://leetcode.com',
      'User-Agent': 'Ruan-AI-MCP/0.1'
    },
    body: JSON.stringify({ query, variables })
  });
  await emitToolStep(`Received response from LeetCode GraphQL API (HTTP ${res.status}).`);

  if (!res.ok) {
    const err = new Error(`LeetCode GraphQL returned HTTP ${res.status}`);
    err.code = 'LEETCODE_API_ERROR';
    throw err;
  }

  const json = await res.json();
  if (Array.isArray(json.errors) && json.errors.length > 0) {
    const err = new Error(json.errors[0]?.message || 'LeetCode query failed');
    err.code = 'LEETCODE_GRAPHQL_ERROR';
    throw err;
  }

  lcCache.set(cacheKey, { at: Date.now(), data: json.data });
  return json.data;
}

export async function getLeetCodeProfile(creds, { username } = {}) {
  const targetUser = resolveTargetUsername(username, creds?.username);
  if (!targetUser) {
    throw new Error('LeetCode username is required. Connect your LeetCode account in Connections or provide a username.');
  }

  await emitToolStep(`Querying LeetCode profile stats for "${targetUser}"...`);

  const query = `
    query getUserProfile($username: String!) {
      allQuestionsCount { difficulty count }
      matchedUser(username: $username) {
        username
        profile {
          realName
          ranking
          reputation
          countryName
        }
        submitStatsGlobal {
          acSubmissionNum {
            difficulty
            count
            submissions
          }
        }
        userCalendar {
          streak
          totalActiveDays
        }
        badges {
          displayName
        }
      }
    }
  `;

  let data;
  try {
    data = await lcQuery(query, { username: targetUser });
  } catch (err) {
    if (/does not exist|not found/i.test(err.message || '')) {
      throw new Error(
        `LeetCode user "${targetUser}" was not found.${creds?.username && creds.username !== targetUser ? ` (Connected account: "${creds.username}")` : ''}`
      );
    }
    throw err;
  }
  const user = data?.matchedUser;
  if (!user) {
    throw new Error(`LeetCode user "${targetUser}" was not found.`);
  }

  const solvedMap = {};
  for (const row of user.submitStatsGlobal?.acSubmissionNum || []) {
    solvedMap[row.difficulty] = { count: row.count, submissions: row.submissions };
  }

  const totalMap = {};
  for (const row of data?.allQuestionsCount || []) {
    totalMap[row.difficulty] = row.count;
  }

  return {
    username: user.username,
    realName: user.profile?.realName || null,
    ranking: user.profile?.ranking || null,
    reputation: user.profile?.reputation || 0,
    streak: user.userCalendar?.streak || 0,
    totalActiveDays: user.userCalendar?.totalActiveDays || 0,
    badges: (user.badges || []).map(b => b.displayName),
    solved: {
      all: solvedMap.All?.count || 0,
      easy: solvedMap.Easy?.count || 0,
      medium: solvedMap.Medium?.count || 0,
      hard: solvedMap.Hard?.count || 0
    },
    totalsAvailable: totalMap
  };
}

export async function getLeetCodeRecentSubmissions(creds, { username, limit = 15, acceptedOnly = true } = {}) {
  const targetUser = resolveTargetUsername(username, creds?.username);
  if (!targetUser) throw new Error('LeetCode username is required.');

  await emitToolStep(`Fetching recent submissions for LeetCode user "${targetUser}"...`);

  const cap = Math.max(1, Math.min(Number(limit) || 15, 30));
  const query = acceptedOnly
    ? `
      query recentAc($username: String!, $limit: Int!) {
        recentAcSubmissionList(username: $username, limit: $limit) {
          id
          title
          titleSlug
          timestamp
          lang
        }
      }
    `
    : `
      query recentAll($username: String!, $limit: Int!) {
        recentSubmissionList(username: $username, limit: $limit) {
          title
          titleSlug
          timestamp
          statusDisplay
          lang
        }
      }
    `;

  const data = await lcQuery(query, { username: targetUser, limit: cap });
  const rawList = acceptedOnly ? data?.recentAcSubmissionList : data?.recentSubmissionList;

  return {
    username: targetUser,
    acceptedOnly,
    submissions: (rawList || []).map(s => ({
      title: s.title,
      slug: s.titleSlug,
      lang: s.lang || null,
      status: s.statusDisplay || 'Accepted',
      submittedAt: s.timestamp ? new Date(Number(s.timestamp) * 1000).toISOString() : null,
      url: `https://leetcode.com/problems/${s.titleSlug}/`
    }))
  };
}

export async function getLeetCodeTopicStats(creds, { username } = {}) {
  const targetUser = resolveTargetUsername(username, creds?.username);
  if (!targetUser) throw new Error('LeetCode username is required.');

  await emitToolStep(`Fetching topic mastery breakdown for LeetCode user "${targetUser}"...`);

  const query = `
    query skillStats($username: String!) {
      matchedUser(username: $username) {
        tagProblemCounts {
          advanced { tagName problemsSolved }
          intermediate { tagName problemsSolved }
          fundamental { tagName problemsSolved }
        }
      }
    }
  `;

  const data = await lcQuery(query, { username: targetUser });
  const counts = data?.matchedUser?.tagProblemCounts;
  if (!counts) {
    throw new Error(`Topic stats unavailable for LeetCode user '${targetUser}'.`);
  }

  const sortTopics = (arr = []) =>
    [...arr]
      .filter(t => t.problemsSolved > 0)
      .sort((a, b) => b.problemsSolved - a.problemsSolved)
      .slice(0, 15);

  return {
    username: targetUser,
    fundamental: sortTopics(counts.fundamental),
    intermediate: sortTopics(counts.intermediate),
    advanced: sortTopics(counts.advanced)
  };
}

export async function getLeetCodeDailyChallenge() {
  const query = `
    query questionOfToday {
      activeDailyCodingChallengeQuestion {
        date
        link
        question {
          frontendQuestionId: questionFrontendId
          title
          titleSlug
          difficulty
          acRate
          topicTags { name }
        }
      }
    }
  `;

  const data = await lcQuery(query);
  const daily = data?.activeDailyCodingChallengeQuestion;
  if (!daily?.question) {
    throw new Error('Could not fetch today\'s LeetCode Daily Challenge.');
  }

  return {
    date: daily.date,
    id: daily.question.frontendQuestionId,
    title: daily.question.title,
    difficulty: daily.question.difficulty,
    acRate: Number(daily.question.acRate?.toFixed(1) || 0),
    topics: (daily.question.topicTags || []).map(t => t.name),
    url: `https://leetcode.com${daily.link}`
  };
}

