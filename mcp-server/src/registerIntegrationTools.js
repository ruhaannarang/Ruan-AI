import { z } from 'zod';
import {
  okToolResult,
  errToolResult,
  resolveIntegrationCredentials,
  enableToolProgressContext,
  isPlaceholderUsername
} from './toolHelpers.js';
import {
  listCalendarEvents,
  createCalendarEvent,
  updateCalendarEvent,
  deleteCalendarEvent
} from './tools/integrations/googleCalendarTool.js';
import {
  listTaskLists,
  listTasks,
  createTask,
  updateTask,
  completeTask,
  deleteTask
} from './tools/integrations/googleTasksTool.js';
import {
  listGmailMessages,
  getGmailMessage,
  listGmailLabels,
  createGmailDraft,
  sendGmailMessage,
  modifyGmailLabels,
  trashGmailMessage
} from './tools/integrations/googleGmailTool.js';
import {
  searchNotion,
  getNotionPage,
  queryNotionDatabase,
  createNotionPage,
  appendNotionBlocks
} from './tools/integrations/notionTool.js';
import {
  getGitHubProfile,
  listGitHubRepos,
  getGitHubRepoDetails,
  getGitHubActivity,
  createGitHubIssue
} from './tools/integrations/githubTool.js';
import {
  getLeetCodeProfile,
  getLeetCodeRecentSubmissions,
  getLeetCodeTopicStats,
  getLeetCodeDailyChallenge
} from './tools/integrations/leetcodeTool.js';
import { searchWeb, readSafeWebPage } from './tools/integrations/webSearchTool.js';

/**
 * Registers all cloud & developer integration MCP tools (Google Calendar, Google Tasks,
 * Notion, GitHub, LeetCode) onto the McpServer instance.
 */
export function registerIntegrationTools(server) {
  enableToolProgressContext(server);
  // ---------------- GOOGLE CALENDAR ----------------

  server.registerTool(
    'calendar_list_events',
    {
      title: 'List Google Calendar Events',
      description: 'Lists events from the user\'s Google Calendar within a startDate..endDate range.',
      inputSchema: {
        startDate: z.string().optional().describe('Start date (YYYY-MM-DD) or ISO timestamp'),
        endDate: z.string().optional().describe('End date (YYYY-MM-DD) or ISO timestamp'),
        query: z.string().optional().describe('Optional text filter'),
        calendarId: z.string().optional().default('primary'),
        maxResults: z.number().int().min(1).max(100).optional().default(25)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'calendar', provider: 'google_workspace', requiresApproval: false }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await listCalendarEvents(creds.accessToken, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'calendar_create_event',
    {
      title: 'Create Google Calendar Event',
      description: 'Creates a new event in the user\'s Google Calendar.',
      inputSchema: {
        summary: z.string().min(1).describe('Event title'),
        start: z.string().min(1).describe('Start date (YYYY-MM-DD) or ISO 8601 datetime'),
        end: z.string().optional().describe('End date or ISO 8601 datetime (defaults to +1h for timed events)'),
        description: z.string().optional(),
        location: z.string().optional(),
        timezone: z.string().optional(),
        allDay: z.boolean().optional().default(false),
        calendarId: z.string().optional().default('primary')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'calendar', provider: 'google_workspace', requiresApproval: true }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await createCalendarEvent(creds.accessToken, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'calendar_update_event',
    {
      title: 'Update Google Calendar Event',
      description: 'Updates an existing Google Calendar event by eventId.',
      inputSchema: {
        eventId: z.string().min(1),
        summary: z.string().optional(),
        start: z.string().optional(),
        end: z.string().optional(),
        description: z.string().optional(),
        location: z.string().optional(),
        timezone: z.string().optional(),
        calendarId: z.string().optional().default('primary')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'calendar', provider: 'google_workspace', requiresApproval: true }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await updateCalendarEvent(creds.accessToken, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'calendar_delete_event',
    {
      title: 'Delete Google Calendar Event',
      description: 'Deletes a Google Calendar event by eventId.',
      inputSchema: {
        eventId: z.string().min(1),
        calendarId: z.string().optional().default('primary')
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
      _meta: { tier: 3, category: 'calendar', provider: 'google_workspace', requiresApproval: true }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await deleteCalendarEvent(creds.accessToken, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  // ---------------- GOOGLE TASKS ----------------

  server.registerTool(
    'tasks_list_tasklists',
    {
      title: 'List Google Task Lists',
      description: 'Lists the user\'s Google Tasks lists.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'tasks', provider: 'google_workspace', requiresApproval: false }
    },
    async (_args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await listTaskLists(creds.accessToken));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'tasks_list_tasks',
    {
      title: 'List Google Tasks',
      description: 'Lists Google Tasks (optionally filtered by dueMin/dueMax YYYY-MM-DD date range).',
      inputSchema: {
        tasklistId: z.string().optional().default('@default'),
        showCompleted: z.boolean().optional().default(false),
        dueMin: z.string().optional(),
        dueMax: z.string().optional(),
        maxResults: z.number().int().min(1).max(100).optional().default(30)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'tasks', provider: 'google_workspace', requiresApproval: false }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await listTasks(creds.accessToken, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'tasks_create_task',
    {
      title: 'Create Google Task',
      description: 'Creates a new task in Google Tasks.',
      inputSchema: {
        title: z.string().min(1).describe('Task title'),
        notes: z.string().optional(),
        due: z.string().optional().describe('Due date (YYYY-MM-DD or ISO timestamp)'),
        tasklistId: z.string().optional().default('@default')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'tasks', provider: 'google_workspace', requiresApproval: true }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await createTask(creds.accessToken, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'tasks_complete_task',
    {
      title: 'Complete Google Task',
      description: 'Marks a Google Task as completed.',
      inputSchema: {
        taskId: z.string().min(1),
        tasklistId: z.string().optional().default('@default')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'tasks', provider: 'google_workspace', requiresApproval: true }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await completeTask(creds.accessToken, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'tasks_update_task',
    {
      title: 'Update Google Task',
      description: 'Updates title, notes, due date, or status of a Google Task.',
      inputSchema: {
        taskId: z.string().min(1),
        title: z.string().optional(),
        notes: z.string().optional(),
        due: z.string().optional(),
        status: z.enum(['needsAction', 'completed']).optional(),
        tasklistId: z.string().optional().default('@default')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'tasks', provider: 'google_workspace', requiresApproval: true }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await updateTask(creds.accessToken, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'tasks_delete_task',
    {
      title: 'Delete Google Task',
      description: 'Deletes a Google Task by taskId.',
      inputSchema: {
        taskId: z.string().min(1),
        tasklistId: z.string().optional().default('@default')
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
      _meta: { tier: 3, category: 'tasks', provider: 'google_workspace', requiresApproval: true }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await deleteTask(creds.accessToken, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  // ---------------- GOOGLE GMAIL ----------------

  server.registerTool(
    'gmail_list_messages',
    {
      title: 'List Gmail Messages',
      description: 'Searches or lists emails from the user\'s Gmail inbox using Gmail query syntax (e.g., "is:unread", "from:alice@example.com", "newer_than:7d").',
      inputSchema: {
        query: z.string().optional().describe('Gmail search query string (optional)'),
        labelIds: z.array(z.string()).optional().describe('Optional label filters like ["INBOX"] or ["UNREAD"]'),
        maxResults: z.number().int().min(1).max(25).optional().default(10),
        includeSpamTrash: z.boolean().optional().default(false)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'gmail', provider: 'google_workspace', requiresApproval: false }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await listGmailMessages(creds.accessToken, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'gmail_get_message',
    {
      title: 'Read Gmail Message',
      description: 'Reads the full subject, headers, decoded body, and attachment metadata of a Gmail email by messageId.',
      inputSchema: {
        messageId: z.string().min(1),
        maxBodyLength: z.number().int().min(200).max(15000).optional().default(6000)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'gmail', provider: 'google_workspace', requiresApproval: false }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await getGmailMessage(creds.accessToken, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'gmail_list_labels',
    {
      title: 'List Gmail Labels',
      description: 'Lists Gmail system and custom labels/folders (INBOX, SENT, STARRED, IMPORTANT, custom labels).',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'gmail', provider: 'google_workspace', requiresApproval: false }
    },
    async (_args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await listGmailLabels(creds.accessToken));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'gmail_create_draft',
    {
      title: 'Create Gmail Draft',
      description: 'Creates a draft email in the user\'s Gmail Drafts folder without sending it.',
      inputSchema: {
        to: z.string().min(1).describe('Recipient email address(es)'),
        subject: z.string().min(1),
        body: z.string().min(1),
        cc: z.string().optional(),
        bcc: z.string().optional(),
        threadId: z.string().optional().describe('Optional Gmail threadId for reply drafts')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'gmail', provider: 'google_workspace', requiresApproval: true }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await createGmailDraft(creds.accessToken, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'gmail_send_message',
    {
      title: 'Send Gmail Email',
      description: 'Sends an email from the user\'s connected Gmail account. Always requires explicit one-time confirmation.',
      inputSchema: {
        to: z.string().min(1).describe('Recipient email address(es)'),
        subject: z.string().min(1),
        body: z.string().min(1),
        cc: z.string().optional(),
        bcc: z.string().optional(),
        threadId: z.string().optional().describe('Optional Gmail threadId to reply inside an existing thread'),
        inReplyTo: z.string().optional().describe('Optional Message-ID header when replying')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 3, category: 'gmail', provider: 'google_workspace', requiresApproval: true }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await sendGmailMessage(creds.accessToken, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'gmail_modify_labels',
    {
      title: 'Modify Gmail Labels',
      description: 'Updates labels on an email (e.g., mark read by removing UNREAD, archive by removing INBOX, star by adding STARRED).',
      inputSchema: {
        messageId: z.string().min(1),
        addLabelIds: z.array(z.string()).optional().default([]),
        removeLabelIds: z.array(z.string()).optional().default([])
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'gmail', provider: 'google_workspace', requiresApproval: true }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await modifyGmailLabels(creds.accessToken, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'gmail_trash_message',
    {
      title: 'Move Gmail Email to Trash',
      description: 'Moves a specific Gmail email to Trash (recoverable in Gmail Trash).',
      inputSchema: {
        messageId: z.string().min(1)
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
      _meta: { tier: 3, category: 'gmail', provider: 'google_workspace', requiresApproval: true }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'google_workspace');
        return okToolResult(await trashGmailMessage(creds.accessToken, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  // ---------------- NOTION ----------------

  server.registerTool(
    'notion_search',
    {
      title: 'Search Notion Workspace',
      description: 'Searches pages and databases in the user\'s Notion workspace.',
      inputSchema: {
        query: z.string().optional().default(''),
        filterType: z.enum(['page', 'database']).optional(),
        limit: z.number().int().min(1).max(50).optional().default(15)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'notion', provider: 'notion', requiresApproval: false }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'notion');
        return okToolResult(await searchNotion(creds.token, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'notion_get_page',
    {
      title: 'Read Notion Page',
      description: 'Reads the content and metadata of a Notion page by pageId.',
      inputSchema: {
        pageId: z.string().min(1)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'notion', provider: 'notion', requiresApproval: false }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'notion');
        return okToolResult(await getNotionPage(creds.token, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'notion_query_database',
    {
      title: 'Query Notion Database',
      description: 'Queries rows and properties from a Notion database by databaseId.',
      inputSchema: {
        databaseId: z.string().min(1),
        limit: z.number().int().min(1).max(50).optional().default(25)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'notion', provider: 'notion', requiresApproval: false }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'notion');
        return okToolResult(await queryNotionDatabase(creds.token, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'notion_create_page',
    {
      title: 'Create Notion Page',
      description: 'Creates a new note/page in Notion under a parent page or database.',
      inputSchema: {
        title: z.string().min(1),
        content: z.string().optional().default(''),
        parentId: z.string().optional().describe('Parent Notion page or database ID (auto-selects first shared page if omitted)'),
        parentType: z.enum(['page', 'database']).optional().default('page')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'notion', provider: 'notion', requiresApproval: true }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'notion');
        return okToolResult(await createNotionPage(creds.token, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'notion_append_blocks',
    {
      title: 'Append to Notion Page',
      description: 'Appends text, headings, bullets, or to-do blocks to an existing Notion page.',
      inputSchema: {
        pageId: z.string().min(1),
        content: z.string().min(1)
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'notion', provider: 'notion', requiresApproval: true }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'notion');
        return okToolResult(await appendNotionBlocks(creds.token, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  // ---------------- GITHUB ----------------

  server.registerTool(
    'github_get_profile',
    {
      title: 'Get GitHub Profile',
      description: 'Fetches GitHub user profile stats (bio, public/private repo count, followers).',
      inputSchema: {
        username: z.string().optional().describe('Optional GitHub username (defaults to connected account)')
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'github', provider: 'github', requiresApproval: false }
    },
    async (args, extra) => {
      try {
        let creds = {};
        try {
          creds = await resolveIntegrationCredentials(extra, 'github');
        } catch (credErr) {
          if (isPlaceholderUsername(args.username)) throw credErr;
        }
        return okToolResult(await getGitHubProfile(creds, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'github_list_repos',
    {
      title: 'List GitHub Repositories',
      description: 'Lists GitHub repositories sorted by recent update, stars, or creation.',
      inputSchema: {
        username: z.string().optional(),
        sort: z.enum(['updated', 'created', 'pushed', 'full_name']).optional().default('updated'),
        limit: z.number().int().min(1).max(50).optional().default(15)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'github', provider: 'github', requiresApproval: false }
    },
    async (args, extra) => {
      try {
        let creds = {};
        try {
          creds = await resolveIntegrationCredentials(extra, 'github');
        } catch (credErr) {
          if (isPlaceholderUsername(args.username)) throw credErr;
        }
        return okToolResult(await listGitHubRepos(creds, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'github_get_repo_details',
    {
      title: 'Inspect GitHub Repository',
      description: 'Gets details, recent commits, and open issues/PRs for a GitHub repository.',
      inputSchema: {
        owner: z.string().optional().describe('Owner login (defaults to connected GitHub user)'),
        repo: z.string().min(1).describe('Repository name')
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'github', provider: 'github', requiresApproval: false }
    },
    async (args, extra) => {
      try {
        let creds = {};
        try {
          creds = await resolveIntegrationCredentials(extra, 'github');
        } catch (credErr) {
          if (isPlaceholderUsername(args.owner)) throw credErr;
        }
        return okToolResult(await getGitHubRepoDetails(creds, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'github_get_activity',
    {
      title: 'Get GitHub Activity',
      description: 'Fetches recent GitHub push, PR, and issue activity for the user.',
      inputSchema: {
        username: z.string().optional(),
        limit: z.number().int().min(1).max(30).optional().default(15)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'github', provider: 'github', requiresApproval: false }
    },
    async (args, extra) => {
      try {
        let creds = {};
        try {
          creds = await resolveIntegrationCredentials(extra, 'github');
        } catch (credErr) {
          if (isPlaceholderUsername(args.username)) throw credErr;
        }
        return okToolResult(await getGitHubActivity(creds, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'github_create_issue',
    {
      title: 'Create GitHub Issue',
      description: 'Creates a new issue in a GitHub repository (requires GitHub PAT).',
      inputSchema: {
        owner: z.string().optional(),
        repo: z.string().min(1),
        title: z.string().min(1),
        body: z.string().optional().default(''),
        labels: z.array(z.string()).optional()
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'github', provider: 'github', requiresApproval: true }
    },
    async (args, extra) => {
      try {
        const creds = await resolveIntegrationCredentials(extra, 'github');
        return okToolResult(await createGitHubIssue(creds, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  // ---------------- LEETCODE ----------------

  server.registerTool(
    'leetcode_get_profile',
    {
      title: 'Get LeetCode Profile Stats',
      description: 'Fetches solved problem counts (Easy/Medium/Hard), ranking, streak, active days, and badges for a LeetCode user.',
      inputSchema: {
        username: z.string().optional().describe('Optional LeetCode username (defaults to connected account)')
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'leetcode', provider: 'leetcode', requiresApproval: false }
    },
    async (args, extra) => {
      try {
        let creds = {};
        try {
          creds = await resolveIntegrationCredentials(extra, 'leetcode');
        } catch (credErr) {
          if (isPlaceholderUsername(args.username)) throw credErr;
        }
        return okToolResult(await getLeetCodeProfile(creds, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'leetcode_get_recent_submissions',
    {
      title: 'Get LeetCode Recent Submissions',
      description: 'Lists recent LeetCode submissions (accepted or all recent attempts) with language and timestamps.',
      inputSchema: {
        username: z.string().optional(),
        limit: z.number().int().min(1).max(30).optional().default(15),
        acceptedOnly: z.boolean().optional().default(true)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'leetcode', provider: 'leetcode', requiresApproval: false }
    },
    async (args, extra) => {
      try {
        let creds = {};
        try {
          creds = await resolveIntegrationCredentials(extra, 'leetcode');
        } catch (credErr) {
          if (isPlaceholderUsername(args.username)) throw credErr;
        }
        return okToolResult(await getLeetCodeRecentSubmissions(creds, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'leetcode_get_topic_stats',
    {
      title: 'Get LeetCode Topic Mastery',
      description: 'Lists LeetCode problems solved grouped by topic/algorithm tag (Arrays, DP, Graphs, Trees, etc.).',
      inputSchema: {
        username: z.string().optional()
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'leetcode', provider: 'leetcode', requiresApproval: false }
    },
    async (args, extra) => {
      try {
        let creds = {};
        try {
          creds = await resolveIntegrationCredentials(extra, 'leetcode');
        } catch (credErr) {
          if (isPlaceholderUsername(args.username)) throw credErr;
        }
        return okToolResult(await getLeetCodeTopicStats(creds, args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'leetcode_get_daily_challenge',
    {
      title: 'Get LeetCode Daily Challenge',
      description: 'Fetches today\'s official LeetCode Daily Challenge problem, difficulty, acceptance rate, and topics.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 0, category: 'leetcode', requiresApproval: false }
    },
    async () => {
      try {
        return okToolResult(await getLeetCodeDailyChallenge());
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  // ---------------- LIVE WEB SEARCH ----------------

  server.registerTool(
    'web_search',
    {
      title: 'Web Search & Source Reader',
      description: 'Searches the live web for current facts, documentation, versions, news, and reads top source excerpts.',
      inputSchema: {
        query: z.string().min(1).describe('Focused search query'),
        maxResults: z.number().int().min(1).max(8).optional().default(5),
        readPages: z.boolean().optional().default(true)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'web', requiresApproval: false }
    },
    async (args) => {
      try {
        return okToolResult(await searchWeb(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'web_read_page',
    {
      title: 'Read Public Web Page',
      description: 'Reads clean text content from a public http/https webpage URL.',
      inputSchema: {
        url: z.string().url().describe('Public HTTP or HTTPS URL to inspect'),
        maxChars: z.number().int().min(300).max(6000).optional().default(2500)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'web', requiresApproval: false }
    },
    async (args) => {
      try {
        return okToolResult(await readSafeWebPage(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );
}
