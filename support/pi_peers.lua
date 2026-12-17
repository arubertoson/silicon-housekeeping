-- Normal discovery takes one snapshot. A launcher waits only for its own
-- marker, then requires a live answer from Pi, not just a Rex advertisement.
local marker = rex.args.marker
local function describe(id)
  local info = rex.call('client.inspect', { client_id = id })
  for _, item in ipairs(info and info.actions or {}) do
    if item.name == 'pi.describe' and (not marker or item.title == 'Describe Pi inbox ' .. marker) then
      local reply = rex.call('client.perform', { client_id = id, action = item.name, timeout_ms = 500 })
      if reply and reply.performed_by == id and type(reply.result) == 'table' then
        local peer = reply.result
        peer.client = id
        print(rex.json.encode(peer))
        return true
      end
      return
    end
  end
end

for attempt = 1, (marker and 32 or 1) do
  if attempt > 1 then
    rex.sleep(0.25)
  end
  for _, client in ipairs(assert(rex.call('client.list', {})).clients) do
    if client.info.kind == 'cli' and client.connection_state == 'connected' and client.client_id ~= rex.args.self then
      if describe(client.client_id) and marker then
        return
      end
    end
  end
end
