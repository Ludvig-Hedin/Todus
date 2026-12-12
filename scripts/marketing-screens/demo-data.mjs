/**
 * Invented content for the marketing screenshots. Nobody here is a real person
 * and nothing is read from an account: capture.mjs answers every API call the
 * app makes with this file. Addresses use todus.app so no outside domain shows.
 */
export const NOW = new Date('2026-12-08T09:41:00+01:00'); // a Tuesday

const at = (dayOffset, hour, minute = 0) => {
  const d = new Date(NOW);
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hour, minute, 0, 0);
  return d;
};
const iso = (...a) => at(...a).toISOString();

export const USER = { id: 'demo-user', name: 'Alma Berg', email: 'alma@todus.app' };
const CONNECTION = {
  id: 'demo-mail',
  email: USER.email,
  name: USER.name,
  picture: null,
  createdAt: at(-90, 9),
  providerId: 'google',
  color: '#007AFF',
};

const p = (...lines) =>
  `<div style="font-family:-apple-system,Inter,sans-serif;font-size:14px;line-height:1.6">${lines
    .map((l) => `<p style="margin:0 0 12px">${l}</p>`)
    .join('')}</div>`;

const MAIL = [
  {
    id: 'kitchen',
    from: 'Johan Ek',
    subject: 'Kitchen drawings, second round',
    when: at(0, 9, 12),
    unread: true,
    labels: ['Vasastan flat'],
    body: p(
      'Hi Alma,',
      'Here is the second round of drawings for the Vasastan kitchen. The island is now 20 cm shorter, so the balcony door opens all the way.',
      'Two things before we order:',
      '1. Send me your pick for the fronts, oak or ash.<br>2. Confirm the electrician for Thursday at 10:00.',
      'If you can answer by Wednesday lunch, the joiner can start next week.',
      'Johan',
    ),
  },
  {
    id: 'contract',
    from: 'Nadia Rahimi',
    subject: 'Contract for the Vasastan flat',
    when: at(0, 8, 47),
    unread: true,
    labels: ['Vasastan flat'],
    body: p(
      'Hi Alma, the contract is signed on our side. We only need your signature on page four, then we are ready to go.',
    ),
  },
  {
    id: 'lunch',
    from: 'Sara Lindqvist',
    subject: 'Lunch on Friday?',
    when: at(0, 8, 5),
    unread: false,
    labels: [],
    body: p('The new place by the canal finally has a table. 12:30 on Friday?'),
  },
  {
    id: 'photos',
    from: 'Oskar Nyman',
    subject: 'Photos from the site visit',
    when: at(-1, 16, 20),
    unread: false,
    labels: ['Vasastan flat'],
    body: p(
      'All 24 photos from Monday are attached. The ceiling in the hall looks better than we thought.',
    ),
  },
  {
    id: 'invoice',
    from: 'Elin Holm',
    subject: 'Invoice for November',
    when: at(-1, 14, 2),
    unread: false,
    labels: ['Studio'],
    body: p(
      'Hi! Here is the invoice for November. It is due on the 18th. Thanks for a good month.',
    ),
  },
  {
    id: 'delivery',
    from: 'Mikael Strand',
    subject: 'Delivery window for the tiles',
    when: at(-1, 11, 31),
    unread: false,
    labels: ['Vasastan flat'],
    body: p(
      'The tiles arrive on Friday between 8 and 12. Someone has to be there to open the gate.',
    ),
  },
  {
    id: 'minutes',
    from: 'Leo Sand',
    subject: 'Minutes from Monday',
    when: at(-1, 10, 15),
    unread: false,
    labels: ['Studio'],
    body: p(
      'Short version: the budget holds, the schedule moves one week and Alma books the photographer.',
    ),
  },
  {
    id: 'intro',
    from: 'Ida Forsberg',
    subject: 'Intro to a new client',
    when: at(-2, 17, 44),
    unread: false,
    labels: ['Studio'],
    body: p(
      'Meet the Hallberg family. They are looking for someone to redo a summer house on Gotland.',
    ),
  },
  {
    id: 'lamp',
    from: 'Tove Alm',
    subject: 'The lamp you asked about',
    when: at(-3, 13, 8),
    unread: false,
    labels: [],
    body: p('We have two left in brass. I can hold one for you until Monday.'),
  },
  {
    id: 'course',
    from: 'Evening Ceramics',
    subject: 'Your spot is confirmed',
    when: at(-4, 9, 30),
    unread: false,
    labels: [],
    body: p('See you on Tuesday at 18:00. Clay and aprons are included.'),
  },
];
const mail = (name) => `${name.split(' ')[0].toLowerCase()}@todus.app`;

const LABELS = [
  {
    id: 'l1',
    name: 'Vasastan flat',
    color: { backgroundColor: '#D6E6FF', textColor: '#1B4F9C' },
    type: 'user',
  },
  {
    id: 'l2',
    name: 'Studio',
    color: { backgroundColor: '#E3F1E2', textColor: '#2F6B34' },
    type: 'user',
  },
];

const message = (m) => ({
  id: `${m.id}-1`,
  connectionId: CONNECTION.id,
  threadId: m.id,
  title: m.subject,
  subject: m.subject,
  tags: [
    { id: 'INBOX', name: 'INBOX', type: 'system' },
    ...(m.unread ? [{ id: 'UNREAD', name: 'UNREAD', type: 'system' }] : []),
  ],
  sender: { name: m.from, email: mail(m.from) },
  to: [{ name: USER.name, email: USER.email }],
  cc: null,
  bcc: null,
  tls: true,
  receivedOn: m.when.toISOString(),
  unread: m.unread,
  body: m.body,
  processedHtml: m.body,
  decodedBody: m.body,
  blobUrl: '',
  attachments: [],
  isDraft: false,
});

const thread = (id) => {
  // Ids arrive qualified with the account (`<connection>:<thread>`), so match the end.
  const m = MAIL.find((x) => String(id).endsWith(x.id)) ?? MAIL[0];
  const msg = message(m);
  return {
    messages: [msg],
    latest: msg,
    hasUnread: m.unread,
    totalReplies: 1,
    labels: LABELS.filter((l) => m.labels.includes(l.name)).map(({ id: i, name }) => ({
      id: i,
      name,
    })),
    isLatestDraft: false,
  };
};

const FOLDERS = [
  { id: 'f1', name: 'Vasastan flat', color: '#007AFF', icon: null, position: 0 },
  { id: 'f2', name: 'Studio', color: '#34C759', icon: null, position: 1 },
  { id: 'f3', name: 'Home', color: '#FF9500', icon: null, position: 2 },
].map((f) => ({ ...f, userId: USER.id, createdAt: at(-60, 9), updatedAt: at(-1, 9) }));

const task = (id, title, o = {}) => ({
  id,
  userId: USER.id,
  title,
  description: '',
  status: 'todo',
  priority: 'none',
  dueDate: null,
  folderId: null,
  reminderIdentifier: null,
  emailThreadId: null,
  eventId: null,
  createdAt: at(-3, 9),
  updatedAt: at(-1, 9),
  ...o,
});
const TASKS = [
  task('t1', 'Answer Johan about oak or ash', {
    priority: 'high',
    dueDate: at(0, 15),
    folderId: 'f1',
    emailThreadId: 'kitchen',
    description: 'He needs it before Wednesday lunch.',
  }),
  task('t10', 'Confirm the electrician for Thursday', {
    priority: 'high',
    dueDate: at(0, 16),
    folderId: 'f1',
    emailThreadId: 'kitchen',
  }),
  task('t2', 'Sign page four of the contract', {
    priority: 'high',
    dueDate: at(0, 17),
    folderId: 'f1',
    emailThreadId: 'contract',
  }),
  task('t3', 'Book the photographer', { priority: 'medium', dueDate: at(1, 12), folderId: 'f2' }),
  task('t4', 'Order the brass lamp', { priority: 'low', dueDate: at(3, 12), folderId: 'f3' }),
  task('t5', 'Write the Gotland proposal', {
    status: 'doing',
    priority: 'medium',
    dueDate: at(2, 16),
    folderId: 'f2',
    emailThreadId: 'intro',
    description: 'Two pages, with a rough budget.',
  }),
  task('t6', 'Tile plan for the bathroom', {
    status: 'doing',
    priority: 'medium',
    dueDate: at(1, 17),
    folderId: 'f1',
  }),
  task('t7', 'Pay the November invoice', {
    status: 'done',
    dueDate: at(-1, 12),
    folderId: 'f2',
    emailThreadId: 'invoice',
  }),
  task('t8', 'Sort photos from the site visit', {
    status: 'done',
    dueDate: at(-1, 15),
    folderId: 'f1',
  }),
  task('t9', 'Measure the hallway', { status: 'done', dueDate: at(-1, 11), folderId: 'f1' }),
];

const CALENDARS = [
  { id: 'primary', name: 'Studio', color: '#007AFF', primary: true, accessRole: 'owner' },
  { id: 'private', name: 'Private', color: '#34C759', primary: false, accessRole: 'owner' },
];
let n = 0;
const event = (title, d, h1, m1, h2, m2, color, o = {}) => ({
  id: `e${++n}`,
  title,
  description: null,
  location: null,
  startTime: iso(d, h1, m1),
  endTime: iso(d, h2, m2),
  allDay: false,
  color,
  htmlLink: null,
  organizer: USER.email,
  isOrganizer: true,
  calendarId: color === '#34C759' ? 'private' : 'primary',
  connectionId: CONNECTION.id,
  connectionEmail: CONNECTION.email,
  connectionColor: CONNECTION.color,
  attendees: [],
  attendeesOmitted: false,
  guestsCanModify: false,
  recurrence: [],
  recurringEventId: null,
  etag: null,
  ...o,
});
const B = '#007AFF';
const G = '#34C759';
const O = '#FF9500';
const P = '#AF52DE';
const EVENTS = [
  event('Week start', -1, 9, 0, 9, 45, B),
  event('Site visit, Vasastan', -1, 10, 30, 12, 0, O, { location: 'Vasastan' }),
  event('Drawings', -1, 13, 30, 15, 30, B),
  event('Call with Nadia', 0, 10, 30, 11, 0, B),
  event('Lunch walk', 0, 12, 0, 12, 45, G),
  event('Tile plan', 0, 14, 0, 16, 0, P),
  event('Ceramics', 0, 18, 0, 20, 0, G),
  event('Gotland proposal', 1, 9, 0, 11, 30, P),
  event('Photographer', 1, 13, 0, 13, 45, B),
  event('Electrician on site', 2, 10, 0, 11, 30, O, { location: 'Vasastan' }),
  event('Meeting the Hallbergs', 2, 14, 0, 15, 0, B),
  event('Tiles arrive', 3, 8, 0, 9, 30, O),
  event('Lunch with Sara', 3, 12, 30, 13, 30, G),
  event('Week review', 3, 15, 0, 15, 45, B),
  event('Market', 4, 10, 0, 11, 30, G),
];

const meeting = (id, title, d, h, status, o = {}) => ({
  id,
  userId: USER.id,
  integrationId: null,
  googleEventId: null,
  calendarId: null,
  title,
  description: null,
  meetUrl: 'https://meet.todus.app/demo',
  startsAt: at(d, h),
  endsAt: at(d, h, 45),
  recallBotId: 'bot',
  recallMeetingId: null,
  botJoinedAt: null,
  botLeftAt: null,
  status,
  errorMessage: null,
  participants: [],
  aiSummary: null,
  actionItems: null,
  createdAt: at(-5, 9),
  updatedAt: at(-1, 9),
  ...o,
});
const SUMMARY =
  'The budget for the Vasastan flat holds. The schedule moves one week because the tiles arrive on Friday. Johan has shortened the kitchen island so the balcony door opens fully, and the team picks the wood for the fronts before Wednesday.';
const MEETINGS = [
  meeting('m1', 'Call with Nadia', 0, 10, 'scheduled'),
  meeting('m2', 'Meeting the Hallbergs', 2, 14, 'scheduled'),
  meeting('m3', 'Monday project meeting', -1, 9, 'ready', {
    aiSummary: SUMMARY,
    actionItems: [
      { task: 'Choose oak or ash for the fronts', owner: 'Alma' },
      { task: 'Book the electrician for Thursday', owner: 'Johan' },
      { task: 'Send the new schedule to Nadia', owner: 'Leo' },
    ],
  }),
];
const TRANSCRIPT = [
  ['Johan', 12, 'I took 20 centimetres off the island, so the balcony door opens all the way now.'],
  ['Alma', 24, 'Good. Then the only thing left is the wood for the fronts.'],
  ['Leo', 33, 'The tiles come on Friday, so I suggest we move the schedule one week.'],
  ['Alma', 45, 'That is fine. The budget still holds?'],
  ['Leo', 51, 'It does, with a little to spare.'],
].map(([speakerName, startTime, text], i) => ({
  id: `s${i}`,
  meetingId: 'm3',
  startTime: startTime * 1000,
  endTime: (startTime + 8) * 1000,
  speakerName,
  speakerId: speakerName,
  text,
  confidence: null,
  isFromRealtime: false,
  recallSegmentId: `s${i}`,
  createdAt: at(-1, 10),
}));

const t = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const para = (text) => ({ type: 'paragraph', content: [t(text)] });
const h = (level, text) => ({ type: 'heading', attrs: { level }, content: [t(text)] });
const li = (text) => ({ type: 'listItem', content: [para(text)] });
const DOC_CONTENT = {
  type: 'doc',
  content: [
    para('A short plan for the summer house. It should feel like the house was always this way.'),
    h(2, 'What the family wants'),
    {
      type: 'bulletList',
      content: [
        li('One big room for cooking and eating'),
        li('Two bedrooms that stay cool in July'),
        li('Nothing that needs looking after in winter'),
      ],
    },
    h(2, 'First steps'),
    {
      type: 'orderedList',
      attrs: { start: 1 },
      content: [
        li('Visit the house in January'),
        li('Measure and photograph every room'),
        li('Show two directions in February'),
      ],
    },
    h(2, 'Budget'),
    para(
      'We start with the kitchen and the big room. The bedrooms can wait until next year if needed.',
    ),
  ],
};
const doc = (id, title, emoji, o = {}) => ({
  id,
  userId: USER.id,
  workspaceId: null,
  parentId: null,
  title,
  content: DOC_CONTENT,
  contentText: 'A short plan for the summer house.',
  emoji,
  order: 0,
  isStarred: false,
  linkedThreadId: null,
  linkedEventId: null,
  linkedTaskId: null,
  createdAt: at(-6, 9),
  updatedAt: at(0, 8),
  ...o,
});
const DOCS = [
  doc('d1', 'Gotland proposal', '🏡', { isStarred: true }),
  doc('d2', 'Vasastan, kitchen notes', '🪵', { updatedAt: at(-1, 15) }),
  doc('d3', 'Studio budget 2027', '📒', { updatedAt: at(-2, 12) }),
  doc('d4', 'Packing list for site visits', '🎒', { updatedAt: at(-5, 12) }),
];

const CHAT = [
  { role: 'user', content: 'What do I need to answer today?' },
  {
    role: 'assistant',
    content:
      'Two emails are waiting for you.\n\n1. Johan Ek wants to know if the kitchen fronts should be oak or ash, and if Thursday at 10:00 works for the electrician. He needs to know before Wednesday lunch.\n2. Nadia Rahimi needs your signature on page four of the contract.',
  },
  {
    role: 'user',
    content: 'Oak, and Thursday is fine. Write to Johan.',
  },
  {
    role: 'assistant',
    content:
      'Here is a reply for Johan:\n\nHi Johan, we go with oak. Thursday at 10:00 works for the electrician.\n\nIt is saved as a draft, so you can read it before it goes out.',
  },
];
const CHATS = [
  {
    id: 'c1',
    title: 'What do I need to answer today?',
    folderId: null,
    createdAt: at(0, 9),
    updatedAt: at(0, 9, 35),
  },
  {
    id: 'c2',
    title: 'Plan for the week',
    folderId: null,
    createdAt: at(-1, 8),
    updatedAt: at(-1, 8),
  },
  {
    id: 'c3',
    title: 'Short version of the contract',
    folderId: null,
    createdAt: at(-1, 14),
    updatedAt: at(-1, 14),
  },
  {
    id: 'c4',
    title: 'Reply to the Hallbergs',
    folderId: null,
    createdAt: at(-2, 18),
    updatedAt: at(-2, 18),
  },
];

const SETTINGS = {
  language: 'en',
  timezone: 'Europe/Stockholm',
  location: '',
  dynamicContent: false,
  externalImages: true,
  contextAboutYou: '',
  customPrompt: '',
  trustedSenders: [],
  isOnboarded: true,
  welcomeEmailSent: true,
  colorTheme: 'system',
  todusSignature: true,
  autoRead: false,
  defaultEmailAlias: '',
  categories: [],
  savedMailViews: [],
  accountSignatures: {},
  undoSendEnabled: true,
  imageCompression: 'medium',
  animations: false,
  aiProvider: 'auto',
  aiModel: '',
  ollamaBaseUrl: '',
  aiCanReadTasks: true,
  aiCanWriteTasks: true,
  aiCanReadCalendar: true,
  aiCanWriteCalendar: true,
  aiCanReadEmail: true,
  aiCanSendEmail: true,
  accentColor: 'blue',
  defaultTaskView: 'list',
  openOnLaunch: 'home',
  resumeLastViewedPage: false,
  compactSidebar: false,
  showUnreadBadge: true,
  focusModeEnabled: false,
  groupByThread: true,
  hideAppleSideGmailDuplicates: true,
  aiTone: 'professional',
  taskRemindersEnabled: false,
  calendarRemindersEnabled: false,
  calendarPreferences: { visibleCalendars: {}, hiddenCalendars: {}, defaultCalendarByAccount: {} },
  assistantAutomationPolicy: { autoSendQuietHours: {} },
};

const inRange = (input) =>
  EVENTS.filter(
    (e) =>
      (!input?.timeMin || e.endTime >= input.timeMin) &&
      (!input?.timeMax || e.startTime <= input.timeMax),
  );

const loop = (title, summary, threadId, queue) => ({
  id: `loop-${threadId}`,
  type: 'reply_needed',
  queue,
  status: 'open',
  title,
  summary,
  confidence: 0.9,
  reason: '',
  suggestedActionLabel: null,
  actionLine: null,
  threadId,
  connectionId: CONNECTION.id,
  meetingId: null,
  personEmail: null,
  workstreamKey: null,
  lastReviewedAt: null,
  snoozedUntil: null,
  evidence: [],
});

const ACTIONS = [
  'Send me your pick for the fronts, oak or ash.',
  'Confirm the electrician for Thursday at 10:00.',
];

/** procedure path -> answer */
export const API = {
  'settings.get': () => ({ settings: SETTINGS }),
  'connections.list': () => ({ connections: [CONNECTION], disconnectedIds: [] }),
  'connections.getDefault': () => CONNECTION,
  'labels.list': () => LABELS,
  'mail.listThreads': () => ({
    threads: MAIL.map((m) => ({
      id: m.id,
      historyId: '1',
      latestSender: { name: m.from, email: mail(m.from) },
      latestSubject: m.subject,
      latestReceivedOn: m.when.toISOString(),
      hasUnread: m.unread,
      isStarred: false,
      isImportant: false,
      labelIds: LABELS.filter((l) => m.labels.includes(l.name)).map((l) => l.id),
      snippet: m.body
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140),
      hasDraft: false,
    })),
    nextPageToken: null,
  }),
  'mail.listThreadsMulti': (i) => API['mail.listThreads'](i),
  'mail.get': (i) => thread(i?.id),
  'mail.processEmailContent': (i) => ({
    // Same ground and text colours as the server's email-processor.
    processedHtml: `<style>:host{display:block;line-height:1.5;${i?.theme === 'dark' ? 'background-color:#1A1A1A;color:#fff' : 'background-color:#fff;color:#000'}}</style>${i?.html ?? ''}`,
    hasBlockedImages: false,
  }),
  'mail.getMessageAttachments': () => [],
  'mail.getEmailAliases': () => [{ email: USER.email, name: USER.name, primary: true }],
  'mail.verifyEmail': () => ({ isVerified: false }),
  'mail.deliveries': () => ({ items: [], deliveries: [], nextCursor: null }),
  'drafts.list': () => ({ threads: [], nextPageToken: null }),
  'notes.list': () => ({ notes: [] }),
  'brain.generateSummary': () => null,
  'brain.getState': () => ({ enabled: true }),
  'assistant.getThreadContext': (i) => ({
    threadId: i?.threadId ?? 'kitchen',
    subject: 'Kitchen drawings, second round',
    // Ready-made summaries are switched off in production, so the pictures have none. The
    // actions are what the server's extractActionItems() finds in the email above.
    summary: '',
    aiLeadLine: ACTIONS[0],
    threadKind: 'conversational',
    extractedCode: null,
    extractedReceipt: null,
    recommendation: {
      label: 'Reply now',
      reason: 'The latest message asks for something actionable and you are the next blocker.',
    },
    waitingState: 'waiting_on_me',
    confidence: 0.9,
    riskLevel: 'low',
    reason: '',
    replyNeeded: true,
    followUpNeeded: false,
    meetingRequested: false,
    existingDraft: false,
    actionItems: ACTIONS,
    researchQueries: [],
    suggestedTasks: ACTIONS.map((title) => ({
      title,
      description: 'Created from email assistant suggestions.',
      dueDate: null,
      priority: 'none',
    })),
    suggestedEvent: null,
    relatedTasks: [],
    relatedMeetings: [],
    people: [],
    openLoops: [],
    preparedActions: [],
    changedSinceLastOpen: [],
  }),
  'assistant.listOpenLoops': () => ({ loops: [] }),
  'mail.forceSync': () => ({}),
  'avatar.getByEmail': () => null,
  'bimi.getByEmail': () => null,
  'assistant.getBriefing': () => ({
    generatedAt: NOW.toISOString(),
    today: {
      nextEvent: {
        id: 'm1',
        title: 'Call with Nadia',
        startsAt: iso(0, 10, 30),
        status: 'scheduled',
        aiSummaryReady: false,
      },
      topTask: null,
      urgentReply: null,
    },
    topPriorities: [],
    needsYou: [
      loop(
        'Answer Johan about oak or ash',
        'He needs it before Wednesday lunch.',
        'kitchen',
        'needs_you',
      ),
      loop('Sign the contract for Nadia', 'Only page four is left.', 'contract', 'needs_you'),
    ],
    waitingOn: [
      loop(
        'Mikael confirms the delivery',
        'Tiles, Friday between 8 and 12.',
        'delivery',
        'waiting_on',
      ),
    ],
    prepared: [
      {
        id: 'pa1',
        type: 'draft_reply',
        status: 'pending',
        title: 'Reply to Johan is ready',
        summary: 'Oak for the fronts, and yes to Thursday.',
        confidence: 0.9,
        reason: '',
        preview: null,
        actionLine: null,
        threadId: 'kitchen',
        connectionId: CONNECTION.id,
        meetingId: null,
        personEmail: null,
        workstreamKey: null,
        payload: {},
        evidence: [],
      },
    ],
    upcomingMeetings: [],
    changedSinceLastTime: [],
  }),
  'tasks.list': (i) => ({
    tasks: TASKS.filter(
      (x) => (!i?.folderId || x.folderId === i.folderId) && (!i?.status || x.status === i.status),
    ),
  }),
  'folders.list': () => ({ folders: FOLDERS }),
  'folders.summary': () => ({
    folders: FOLDERS.map((f) => {
      const items = TASKS.filter((x) => x.folderId === f.id);
      return {
        folder: f,
        itemCount: items.length,
        breakdown: { tasks: items.length, chats: 0, emails: 0, events: 0, docs: 0 },
        recentItems: items.slice(0, 3).map((x) => ({
          type: 'task',
          id: x.id,
          title: x.title,
          sortAt: x.updatedAt.toISOString(),
        })),
      };
    }),
  }),
  'calendar.calendars': () => ({ calendars: CALENDARS, scopeMissing: false }),
  'calendar.calendarsMulti': () => ({
    groups: [
      {
        connectionId: CONNECTION.id,
        connectionEmail: CONNECTION.email,
        connectionColor: CONNECTION.color,
        calendars: CALENDARS,
        scopeMissing: false,
        error: null,
      },
    ],
  }),
  'calendar.events': (i) => ({ events: inRange(i), scopeMissing: false }),
  'calendar.eventsMulti': (i) => ({
    events: inRange(i),
    errors: [],
    incomplete: [],
    scopeMissing: false,
  }),
  'meet.listMeetings': () => ({ meetings: MEETINGS, total: MEETINGS.length }),
  'meet.getMeeting': () => ({ ...MEETINGS[2], media: [], transcript: TRANSCRIPT }),
  'meet.getIntegration': () => null,
  'docs.workspaces.list': () => ({ workspaces: [] }),
  'docs.list': () => ({ docs: DOCS }),
  'docs.get': (i) => ({ doc: DOCS.find((d) => d.id === (i?.id ?? i?.docId)) ?? DOCS[0] }),
  'ai.listConversations': () => ({ conversations: CHATS }),
  'ai.getConversation': () => ({ ...CHATS[0], messages: CHAT }),
  'templates.list': () => ({ templates: [] }),
  'shortcut.list': () => ({ shortcuts: [] }),
  'groups.list': () => ({ groups: [] }),
  'sharing.listMine': () => ({ shares: [] }),
  'subscription.getStatus': () => ({
    plan: 'pro',
    status: 'active',
    productId: null,
    interval: null,
    aiUsage: { used: 0, limit: 150, remaining: 150, unlimited: false, resetAt: null },
  }),
  'cookiePreferences.getPreferences': () => ({ necessary: true }),
};
