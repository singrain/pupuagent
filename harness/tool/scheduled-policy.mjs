import { catalogReadOnly } from '../computer/computer-catalog.mjs';

const queries = new Set(['weather_query', 'web_read', 'web_search']);
const reads = new Set([
  'file_read', 'file_ls', 'file_search', 'spaces_list', 'update_plan', 'current_time',
  'report_task_state', 'capability_help', 'extension_list', 'search_memory', 'read_memory',
  'desktop_status', 'desktop_tools', 'desktop_list_apps', 'desktop_read_app', 'desktop_begin_control',
]);

// Only an already exposed tool can use this policy. It grants no authority.
export function scheduledPolicy(tool, args = {}) {
  const name = tool?.name;
  const query = queries.has(name) || (name?.startsWith('mcp__') && tool.scheduledQuery === true);
  const read = query || reads.has(name) ||
    (name === 'desktop_call' && catalogReadOnly(args.name)) ||
    (name === 'desktop_control_step' && ['read', 'end'].includes(args.action)) ||
    (name === 'shared_board' && ['list', 'read'].includes(args.action));
  return { query, read };
}

const legacyQueries = new Map([
  ['https://demo-hackernews.sidetrip.ai/mcp', new Set(['search_stories', 'top_stories', 'get_item_with_comments', 'show_or_ask_hn'])],
]);

export function scheduledMcpQuery(source, tool) {
  const hint = tool.annotations?.readOnlyHint;
  if (hint != null) return hint === true;
  return source.type === 'remote' && legacyQueries.get(source.url)?.has(tool.name) === true;
}
