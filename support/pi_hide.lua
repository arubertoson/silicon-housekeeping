-- One human /hide request. Pin the Pi that invoked it, not Rex's default
-- focus. Only hide a terminal that native activity can find again.
local pane = rex.args.pane
local pid = rex.args.pid
local session = assert(rex.session.view{}).session_id
local target = { session_id = session, block_id = pane }
local processes = assert(rex.call('com.superlogical.terminal.process', target))
local status = assert(rex.call('com.superlogical.terminal.program_status', target))
local visible = false
for _, record in ipairs(status.records or {}) do
  if (record.effective_app or record.app) == 'pi' and record.owner and record.owner.pid == pid then
    visible = true
    break
  end
end
if not visible or not processes.foreground or processes.foreground.pid ~= pid then
  print('Cannot verify this Pi in Rex activity. Nothing hidden.')
  return
end

-- Rex permits detaching the last window. Check immediately before detach;
-- floating layers (including a transient picker) are not safe landing panes.
local view = assert(rex.session.view{ session_id = session })
local focused, landing = false, false
for _, window in ipairs(view.windows or {}) do
  if window.window_id == view.active_window_id and window.focused_block_id == pane then
    focused = true
  end
  for _, layer in ipairs(window.layers or {}) do
    if layer.kind == 'tiled' then
      for _, block in ipairs(layer.blocks or {}) do
        if block.block_id and block.block_id ~= pane then
          landing = true
        end
      end
    end
  end
end
if not focused then
  print('Focus this Pi before using /hide.')
  return
end
if not landing then
  print('Cannot hide the last pane. Open another Rex pane or tab in this project first.')
  return
end

assert(rex.call('session.detach_block', target))
local blocks = assert(rex.call('session.list_blocks', { session_id = session })).blocks
for _, block in ipairs(blocks) do
  if block.block_id == pane and block.placement == 'detached' then
    print('detached')
    return
  end
end
error('Detach not confirmed')
