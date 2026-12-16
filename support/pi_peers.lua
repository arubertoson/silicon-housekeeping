-- One snapshot across the Rex server. A client can disappear at any step.
local function describe(id)
  local info = rex.call('client.inspect', { client_id = id })
  for _, item in ipairs(info and info.actions or {}) do
    if item.name == 'pi.describe' then
      local reply = rex.call('client.perform', { client_id = id, action = item.name, timeout_ms = 500 })
      if reply and reply.performed_by == id and type(reply.result) == 'table' then
        local peer = reply.result
        peer.client = id
        print(rex.json.encode(peer))
      end
      return
    end
  end
end

for _, client in ipairs(assert(rex.call('client.list', {})).clients) do
  if client.info.kind == 'cli' and client.connection_state == 'connected' and client.client_id ~= rex.args.self then
    describe(client.client_id)
  end
end
