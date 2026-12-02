import { emitToolStep, resolveTargetUsername, isPlaceholderUsername } from '../../toolHelpers.js';

const GITHUB_BASE = 'https://api.github.com';

async function githubFetch(token, path, { method = 'GET', body, query } = {}) {
  const url = new URL(`${GITHUB_BASE}${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }

  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Ruan-AI-MCP',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {})
  };

  await emitToolStep(`Sending ${method} request to GitHub API (${path})...`);
  const res = await fetch(url.toString(), {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  await emitToolStep(`Received response from GitHub API (HTTP ${res.status}).`);

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data?.message || `GitHub API returned HTTP ${res.status}`;
    const err = new Error(msg);
    err.code = 'GITHUB_API_ERROR';
    throw err;
  }
  return data;
}

export async function getGitHubProfile(creds, { username } = {}) {
  const hasExplicitUser = !isPlaceholderUsername(username);
  const targetUser = resolveTargetUsername(username, creds?.username);
  const endpoint = creds?.token && !hasExplicitUser ? '/user' : `/users/${encodeURIComponent(targetUser)}`;

  if (!targetUser && !creds?.token) {
    throw new Error('GitHub username is required.');
  }

  await emitToolStep(`Querying GitHub profile for "${targetUser || 'authenticated user'}"...`);

  const u = await githubFetch(creds?.token, endpoint);
  return {
    login: u.login,
    name: u.name || u.login,
    bio: u.bio || null,
    company: u.company || null,
    location: u.location || null,
    publicRepos: u.public_repos,
    privateRepos: u.total_private_repos ?? null,
    followers: u.followers,
    following: u.following,
    htmlUrl: u.html_url,
    createdAt: u.created_at
  };
}

export async function listGitHubRepos(creds, { username, sort = 'updated', limit = 15 } = {}) {
  const hasExplicitUser = !isPlaceholderUsername(username);
  const targetUser = resolveTargetUsername(username, creds?.username);
  const perPage = Math.max(1, Math.min(Number(limit) || 15, 50));

  const useAuthOwn = Boolean(creds?.token) && (!hasExplicitUser || targetUser.toLowerCase() === String(creds.username || '').toLowerCase());
  const endpoint = useAuthOwn ? '/user/repos' : `/users/${encodeURIComponent(targetUser)}/repos`;

  await emitToolStep(`Listing GitHub repositories for "${targetUser || 'authenticated user'}"...`);

  const repos = await githubFetch(creds?.token, endpoint, {
    query: {
      sort,
      direction: 'desc',
      per_page: perPage,
      ...(useAuthOwn ? { affiliation: 'owner,collaborator' } : {})
    }
  });

  return {
    count: repos.length,
    repos: repos.map(r => ({
      fullName: r.full_name,
      name: r.name,
      private: r.private,
      description: r.description || null,
      language: r.language || null,
      stars: r.stargazers_count,
      forks: r.forks_count,
      openIssues: r.open_issues_count,
      updatedAt: r.updated_at,
      pushedAt: r.pushed_at,
      htmlUrl: r.html_url
    }))
  };
}

export async function getGitHubRepoDetails(creds, { owner, repo } = {}) {
  const targetOwner = resolveTargetUsername(owner, creds?.username);
  if (!targetOwner || !repo) {
    throw new Error('Repository owner and repo name are required.');
  }

  const basePath = `/repos/${encodeURIComponent(targetOwner)}/${encodeURIComponent(repo.trim())}`;
  const [meta, commits, issues] = await Promise.all([
    githubFetch(creds?.token, basePath),
    githubFetch(creds?.token, `${basePath}/commits`, { query: { per_page: 8 } }).catch(() => []),
    githubFetch(creds?.token, `${basePath}/issues`, { query: { state: 'open', per_page: 10 } }).catch(() => [])
  ]);

  return {
    fullName: meta.full_name,
    description: meta.description || null,
    defaultBranch: meta.default_branch,
    language: meta.language,
    stars: meta.stargazers_count,
    forks: meta.forks_count,
    openIssues: meta.open_issues_count,
    htmlUrl: meta.html_url,
    recentCommits: (commits || []).map(c => ({
      sha: c.sha?.slice(0, 7),
      message: c.commit?.message?.split('\n')[0] || '',
      author: c.commit?.author?.name || c.author?.login || '',
      date: c.commit?.author?.date || null
    })),
    openIssuesAndPrs: (issues || []).map(i => ({
      number: i.number,
      title: i.title,
      isPullRequest: Boolean(i.pull_request),
      author: i.user?.login || null,
      createdAt: i.created_at
    }))
  };
}

export async function getGitHubActivity(creds, { username, limit = 15 } = {}) {
  const targetUser = resolveTargetUsername(username, creds?.username);
  if (!targetUser) throw new Error('GitHub username is required.');

  await emitToolStep(`Fetching GitHub activity feed for "${targetUser}"...`);

  const events = await githubFetch(creds?.token, `/users/${encodeURIComponent(targetUser)}/events`, {
    query: { per_page: Math.max(1, Math.min(Number(limit) || 15, 30)) }
  });

  return {
    username: targetUser,
    events: (events || []).map(ev => ({
      type: ev.type,
      repo: ev.repo?.name || null,
      createdAt: ev.created_at,
      summary:
        ev.type === 'PushEvent'
          ? `Pushed ${ev.payload?.commits?.length || 0} commit(s)`
          : ev.type === 'PullRequestEvent'
            ? `${ev.payload?.action} PR #${ev.payload?.number}`
            : ev.type === 'IssuesEvent'
              ? `${ev.payload?.action} issue #${ev.payload?.issue?.number}`
              : ev.type
    }))
  };
}

export async function createGitHubIssue(creds, { owner, repo, title, body = '', labels = [] } = {}) {
  if (!creds?.token) {
    const err = new Error('A GitHub Personal Access Token is required to create issues. Add a PAT in Connections.');
    err.code = 'GITHUB_PAT_REQUIRED';
    throw err;
  }

  const targetOwner = resolveTargetUsername(owner, creds.username);
  if (!targetOwner || !repo || !title) {
    throw new Error('owner, repo, and title are required to create a GitHub issue.');
  }

  const issue = await githubFetch(
    creds.token,
    `/repos/${encodeURIComponent(targetOwner)}/${encodeURIComponent(repo.trim())}/issues`,
    {
      method: 'POST',
      body: {
        title: String(title).trim(),
        body: body || undefined,
        ...(Array.isArray(labels) && labels.length > 0 ? { labels } : {})
      }
    }
  );

  return {
    number: issue.number,
    title: issue.title,
    state: issue.state,
    htmlUrl: issue.html_url
  };
}

