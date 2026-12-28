export const messages = {
  zh: {
    basicInfo: '基本信息', scheduleInfo: '时间安排', todayShortcut: '今天', tomorrowShortcut: '明天', ruleDetails: '循环规则说明', viewHelp: '使用说明', moreActions: '更多操作', expandContent: '展开内容', collapseContent: '收起内容', executionPreview: '预计执行：', freeShortHint: '自由任务每天都在今日待办显示，完成状态按原周期刷新。', timedShortHint: '按北京时间安排；执行时间不会触发AI自动工作。', taskList: '任务列表', reloadTask: '重新读取任务', hourOnly: '小时', checkOperation: '核对本次操作', todaySyncing: '正在核对新周期', todayTitle: '今日待办', todayList: '今日任务', backToday: '今日待办', manageSubtitle: '管理全部任务、执行设置与关联会话。',
    todayEmpty: '今天暂无安排', todayEmptyHint: '可在右上角“全部任务”中添加或调整计划。', overdueTasks: '逾期未完成',
    todayFooter: '今日按北京时间筛选，定时任务在前，自由任务在后。', refreshCycleHint: '周期正在刷新，请稍后或点击刷新。',

    deleteTask: '删除', deleteTitle: '确认删除任务？', deleteHint: '删除后无法在界面中恢复，关联会话会保留。', deleteCycleHint: '这会删除整条循环任务，后续周期也将停止。', deleteConflict: '列表已变化，请重新读取并核对要删除的任务。', confirmDelete: '确认删除', deleting: '正在删除…', deadlineDate: '截止日期', clockHour: '小时或自由', clockMinute: '分钟', hourUnit: '时', minuteUnit: '分', executionLabel: '执行时间', executionDate: '执行日期', executionFree: '自由', invalidExecution: '请为当前循环选择有效的执行日期和时刻；5小时循环仅支持自由。',
    executionHint: '自由不限定日期和时刻；具体时刻按北京时间。每7天的第1天是本周期开始当天。执行时间不会停止循环，也不是截止期限。',
    fiveHourFreeHint: '5小时循环固定为自由，不设置执行日期或时刻。',
    executionDay1: '第1天', executionDay2: '第2天', executionDay3: '第3天', executionDay4: '第4天', executionDay5: '第5天', executionDay6: '第6天', executionDay7: '第7天',

    sameDay: '当日', nextDay: '次日', cycleTimeHint: '仅选择时刻，按北京时间保存；每天和每7天循环以周期开始当天为截止日。5小时循环须落在本周期内，跨午夜时会显示“次日”。留空表示不设截止。',
    invalidCycleTime: '请选择有效的时刻（小时和分钟）。', cycleTimeOutside: '所选时刻不在当前5小时周期内，请换一个时刻，或清除截止时间。',

    taskType: '任务类型', repeat_once: '单次', repeatCycle: '循环', repeatInterval: '循环间隔', repeat_5h: '每5小时', repeat_1d: '每天', repeat_7d: '每7天',
    repeatHint: '5小时从新建或更改频率时起算；每天在北京时间00:00刷新；每7天从设置当天的00:00起算。关闭DSH后会在重开时补算。',
    currentCycle: '当前周期：', beforeBoundary: '之前（北京时间）', beijing: '（北京时间）', nextRefresh: '下次刷新：', cycleDone: '本周期已完成', cyclePending: '本周期待完成',
    repeatChangeWarning: '更改任务类型或循环频率后，将开始新的周期并恢复为待完成；原关联和内容保留。',
    repeatDeadlineHint: '截止时间须在上方当前周期内；下一周期会随循环平移。无需截止可留空。',
    cycleDeadline: '截止时间不在当前循环周期内，请调整到上方范围，或清除截止时间后重试。', cycleConflict: '任务周期已变化，已重新读取。请核对当前周期后再操作。',

    linkSession: '关联会话', changeSession: '更换关联', unlinkSession: '取消关联', chooseSession: '选择关联会话', searchSessions: '搜索会话名称或ID', search: '搜索',
    sessionPickerHint: '点击一条会话立即关联；已有的关联会被替换。每个任务只关联一个会话，不会修改聊天内容。',
    loadingSessions: '正在读取会话…', noSessions: '没有可关联的会话。可先新建会话，或换个关键词搜索；归档会话不在候选中。', moreSessions: '加载更多',
    untitledSession: '未命名会话', linkThisSession: '关联', sessionUnavailable: '不可用', sessionArchivedShort: '已归档',
    sessionMissing: '会话不存在！可以取消关联或选择其他会话。', sessionArchived: '关联会话已归档，暂时无法打开。可以取消关联，或在 DSH 中取消归档后再试。',
    sessionInfoFailed: '暂时无法核对关联会话，原关联仍保留。', linkConflict: '任务列表已经变化，请重新载入后核对关联。', reloadSessions: '重新载入',

    taskName: '名称', taskContent: '内容', required: '必填', optional: '选填', edit: '编辑', editTask: '编辑任务',
    editorHint: '写清要做什么，也为自己留出明确的下一步。', nameExample: '例如：高等数学', contentExample: '例如：120分钟集训\n完成定积分练习第1–10题',
    deadlineLabel: '截止时间', cycleDeadlineLabel: '周期截止时间', cycleOverdue: '已逾期 · 周期截止时间', clearDeadline: '清除', localTimeHint: '先选日期，小时和分钟可直接输入；不填表示没有截止时间。按设备本地时间保存。',
    confirmAdd: '确认添加', saveChanges: '保存修改', cancel: '取消', noContent: '未填写内容', overdue: '已逾期 · 截止',
    requiredTitle: '请填写名称，并保持在允许长度内。', requiredContent: '请填写内容，最多5000字。', invalidDeadline: '请选择有效的日期和时间。',
    editConflict: '编辑期间列表发生了变化。草稿已保留，请载入最新任务后重新编辑，避免覆盖其他修改。', reloadEdit: '放弃草稿，载入最新任务',
    discardHint: '有尚未保存的修改，确认放弃吗？', discard: '放弃修改', keepEditing: '继续编辑',

    diagnostics: '诊断信息', diagnosticHint: '这里只包含错误编号、版本和状态，不含密钥、任务内容或聊天正文。', diagnosticText: '脱敏诊断信息',
    copyLogs: '复制日志信息', copySucceeded: '已复制，可以粘贴给 agent。', copyFailed: '复制失败，请手动选中上方信息复制。',
    unexpected: '未知错误，请复制日志信息，向agent求助！',
    storage: '任务暂时无法保存或读取，请重试；持续失败时请复制诊断信息。',
    recovery: '暂时无法确认操作结果，请重启 DSH 后核对列表；不要直接重复新增、编辑或删除。',
    migration: '任务数据升级未完成，原记录没有被清空。请复制诊断信息，暂勿反复操作。',
    unavailable: '任务站服务暂时不可用，请稍后重试或重新加载插件。',
    offline: '连接暂时不可用，请检查网络或重新连接 DSH。',
    invalidResponse: '暂时无法识别服务返回的数据，请刷新或重新加载插件。',
    auth: '登录已失效，请重新登录后重试。', missing: '这项任务已不存在，请刷新列表。',
    closed: '任务站正在重新加载，请稍后重试。', cancelled: '操作已取消，请核对列表后再决定是否操作。',
    reused: '本次操作号与之前的内容不同，请刷新列表后重新操作。',
    syncLive: '实时同步中', syncConnecting: '正在连接实时同步…', syncStopped: '实时同步已暂停，仍可手动刷新。', reconnect: '重新连接',
    title: '任务站', subtitle: '把计划落下来，一件一件完成。', input: '新任务', placeholder: '下一件要完成的事…',
    add: '添加任务', saving: '正在保存…', retry: '重试', refresh: '刷新', loading: '正在读取任务…', emptyTitle: '从一件小事开始',
    emptyHint: '写下你的第一个任务，完成后勾选即可。', pending: '待完成', done: '已完成', all: '全部任务',
    error: '暂时无法读取或保存任务，请重试。', conflict: '任务列表有了新变化，已重新读取，请再次操作。',
    invalid: '任务不能为空或超过长度限制，请修改后再试。', capacity: '任务数量已达到上限。',
    forbidden: '任务站仅供当前 Host 的所有者使用。', uncertain: '尚未确认操作结果。“核对本次操作”会用原操作号重试，请不要另发一次新增、编辑或删除。',
    savedRefreshFailed: '操作已完成，但最新列表读取失败。请刷新列表，无需重复提交。',
    footer: '任务保存在当前 DSH 中，切换对话也会保留。',
  },
  en: {
    basicInfo: 'Basic information', scheduleInfo: 'Schedule', todayShortcut: 'Today', tomorrowShortcut: 'Tomorrow', ruleDetails: 'Repeat rules', viewHelp: 'Help', moreActions: 'More actions', expandContent: 'Show content', collapseContent: 'Collapse content', executionPreview: 'Planned execution:', freeShortHint: 'Flexible tasks appear every day. Completion resets on the original cycle.', timedShortHint: 'Uses Beijing time. The planned time does not start AI work.', taskList: 'Task list', reloadTask: 'Reload task', hourOnly: 'Hour', checkOperation: 'Check this operation', todaySyncing: 'Checking the new cycle', todayTitle: 'Today', todayList: "Today's tasks", backToday: 'Today', manageSubtitle: 'Manage all tasks, execution settings and conversation links.',
    todayEmpty: 'Nothing scheduled for today', todayEmptyHint: 'Use All tasks at the top right to add or adjust a plan.', overdueTasks: 'Overdue and unfinished',
    todayFooter: 'Today follows Beijing time. Scheduled tasks come first, flexible tasks last.', refreshCycleHint: 'The cycle is being refreshed. Wait or refresh the list.',

    deleteTask: 'Delete', deleteTitle: 'Delete this task?', deleteHint: 'This cannot be undone in the interface. The linked conversation will be kept.', deleteCycleHint: 'This removes the entire recurring task, including future cycles.', deleteConflict: 'The list changed. Reload and review the task before deleting.', confirmDelete: 'Confirm deletion', deleting: 'Deleting…', deadlineDate: 'Deadline date', clockHour: 'Hour or flexible', clockMinute: 'Minute', hourUnit: 'h', minuteUnit: 'min', executionLabel: 'Execution time', executionDate: 'Execution day', executionFree: 'Flexible', invalidExecution: 'Choose a valid execution day and time. 5-hour tasks support Flexible only.',
    executionHint: 'Flexible has no scheduled day or time. Clock times use Beijing time. Day 1 is the first day of the cycle. Execution time is a plan, not a deadline or repeat end.',
    fiveHourFreeHint: '5-hour tasks are always Flexible, with no execution day or time.',
    executionDay1: 'Day 1', executionDay2: 'Day 2', executionDay3: 'Day 3', executionDay4: 'Day 4', executionDay5: 'Day 5', executionDay6: 'Day 6', executionDay7: 'Day 7',

    sameDay: 'Same day', nextDay: 'Next day', cycleTimeHint: 'Choose a Beijing time only. Daily and 7-day deadlines use the cycle start date. A 5-hour deadline must fit its window; overnight times show Next day. Leave blank for no deadline.',
    invalidCycleTime: 'Choose a valid hour and minute.', cycleTimeOutside: 'That time falls outside this 5-hour cycle. Choose another time or clear the deadline.',

    taskType: 'Task type', repeat_once: 'Once', repeatCycle: 'Recurring', repeatInterval: 'Repeat interval', repeat_5h: 'Every 5 hours', repeat_1d: 'Daily', repeat_7d: 'Every 7 days',
    repeatHint: '5 hours starts when created or changed. Daily resets at Beijing midnight. 7 days starts at setting-day Beijing midnight. Reopening catches up after shutdown.',
    currentCycle: 'Current cycle:', beforeBoundary: 'exclusive (Beijing time)', beijing: '(Beijing time)', nextRefresh: 'Next reset:', cycleDone: 'Done this cycle', cyclePending: 'To do this cycle',
    repeatChangeWarning: 'Changing type or interval starts a new cycle and resets completion. Content and linked conversation stay unchanged.',
    repeatDeadlineHint: 'Choose a deadline within the current cycle above. It advances with each cycle. Leave blank if unnecessary.',
    cycleDeadline: 'The deadline falls outside this cycle. Adjust it to the range above or clear it.', cycleConflict: 'The task cycle changed. The list was refreshed; check the current cycle before acting.',

    linkSession: 'Link conversation', changeSession: 'Change link', unlinkSession: 'Unlink', chooseSession: 'Choose a conversation', searchSessions: 'Search title or ID', search: 'Search',
    sessionPickerHint: 'Click a conversation to link it immediately, replacing the previous link. One link per task. Chat content stays unchanged.',
    loadingSessions: 'Loading conversations…', noSessions: 'No matching conversations. Create one or try another query. Archived conversations are excluded.', moreSessions: 'Load more',
    untitledSession: 'Untitled conversation', linkThisSession: 'Link', sessionUnavailable: 'Unavailable', sessionArchivedShort: 'Archived',
    sessionMissing: 'Conversation does not exist. Unlink it or choose another.', sessionArchived: 'The linked conversation is archived. Unlink it or unarchive it in DSH before opening.',
    sessionInfoFailed: 'Could not check linked conversations. Existing links are retained.', linkConflict: 'The task list changed. Reload before linking.', reloadSessions: 'Reload',

    taskName: 'Name', taskContent: 'Content', required: 'Required', optional: 'Optional', edit: 'Edit', editTask: 'Edit task',
    editorHint: 'Describe the task and a clear next step.', nameExample: 'For example: Calculus', contentExample: '120-minute practice session\nComplete exercises 1–10.',
    deadlineLabel: 'Deadline', cycleDeadlineLabel: 'Cycle deadline', cycleOverdue: 'Overdue · Cycle deadline', clearDeadline: 'Clear', localTimeHint: 'Choose a date, then type the hour and minute. Leave blank for no deadline. Saved in the device timezone.',
    confirmAdd: 'Confirm addition', saveChanges: 'Save changes', cancel: 'Cancel', noContent: 'No content provided', overdue: 'Overdue · Due',
    requiredTitle: 'Enter a name within the length limit.', requiredContent: 'Enter content, up to 5000 characters.', invalidDeadline: 'Select a valid date and time.',
    editConflict: 'The list changed during editing. Your draft is retained. Load the latest task before editing again to avoid overwriting changes.', reloadEdit: 'Discard draft and load latest task',
    discardHint: 'Discard unsaved changes?', discard: 'Discard changes', keepEditing: 'Keep editing',

    diagnostics: 'Diagnostics', diagnosticHint: 'Only error identity, version and status are included; no credentials, task text or chat content.', diagnosticText: 'Sanitized diagnostics',
    copyLogs: 'Copy diagnostic log', copySucceeded: 'Copied. You can paste it to your agent.', copyFailed: 'Copy failed. Select and copy the text above manually.',
    unexpected: 'Unknown error. Copy the diagnostic log and ask your agent for help.',
    storage: 'Task storage is unavailable. Retry, or copy diagnostics if the problem persists.',
    recovery: 'The storage outcome is uncertain. Restart DSH and reconcile the list before creating, editing or deleting again.',
    migration: 'Task data could not be upgraded. Existing records were not cleared. Copy diagnostics before retrying.',
    unavailable: 'Task station is temporarily unavailable. Retry later or reload the plugin.', offline: 'Connection unavailable. Check the network or reconnect to DSH.',
    invalidResponse: 'The server response could not be read. Refresh or reload the plugin.',
    auth: 'Your login expired. Sign in again and retry.', missing: 'This task no longer exists. Refresh the list.',
    closed: 'Task station is reloading. Retry shortly.', cancelled: 'The operation was cancelled. Check the list before acting again.',
    reused: 'This operation identity was used for different content. Refresh and start a new operation.',
    syncLive: 'Live updates connected', syncConnecting: 'Connecting live updates…', syncStopped: 'Live updates paused. You can still refresh manually.', reconnect: 'Reconnect',
    title: 'Task Station', subtitle: 'Make a plan. Finish one thing at a time.', input: 'New task', placeholder: 'What would you like to finish next?',
    add: 'Add task', saving: 'Saving…', retry: 'Retry', refresh: 'Refresh', loading: 'Loading tasks…', emptyTitle: 'Start with one small thing',
    emptyHint: 'Add your first task, then check it off when done.', pending: 'To do', done: 'Completed', all: 'All tasks',
    error: 'Tasks could not be loaded or saved. Please retry.', conflict: 'The task list changed. It has been refreshed; try the change again.',
    invalid: 'Enter a nonempty task within the length limit.', capacity: 'The task limit has been reached.',
    forbidden: 'The task station is available only to the Host owner.', uncertain: 'The outcome is uncertain. Check this operation retries the original identity; do not issue a new create, edit or delete.',
    savedRefreshFailed: 'The operation succeeded, but the latest list could not be loaded. Refresh the list; do not submit again.',
    footer: 'Tasks stay in this DSH when you switch conversations.',
  },
};

export function errorKey(error, pending) {
  if (error === 'task-station/session-not-found') return 'sessionMissing';
  if (error === 'task-station/session-archived') return 'sessionArchived';
  if (error === 'task-station/cycle-deadline') return 'cycleDeadline';
  if (error === 'task-station/cycle-conflict') return 'cycleConflict';
  if (error === 'task-station/invalid-execution') return 'invalidExecution';
  if (pending) return 'uncertain';
  if (error === 'saved-refresh-failed') return 'savedRefreshFailed';
  if (error === 'task-station/revision-conflict') return 'conflict';
  if (error === 'task-station/invalid-input') return 'invalid';
  if (error === 'task-station/capacity-exceeded') return 'capacity';
  if (error === 'task-station/forbidden') return 'forbidden';
  if (error === 'task-station/store-unavailable') return 'storage';
  if (error === 'task-station/store-unknown-state') return 'recovery';
  if (error === 'task-station/migration-failed') return 'migration';
  if (error === 'task-station/service-unavailable') return 'unavailable';
  if (['task-station/connection-failed', 'read-failed'].includes(error)) return 'offline';
  if (['task-station/invalid-response', 'task-station/invalid-stream'].includes(error)) return 'invalidResponse';
  if (error === 'task-station/auth-required') return 'auth';
  if (error === 'task-station/task-not-found') return 'missing';
  if (error === 'task-station/closed') return 'closed';
  if (error === 'task-station/cancelled') return 'cancelled';
  if (error === 'task-station/request-id-reused') return 'reused';
  return 'unexpected';
}
