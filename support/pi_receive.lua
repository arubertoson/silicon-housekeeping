-- One Rex connection per Pi registration. Only this connection can reply.
local action = 'pi.receive'
local title = 'Receive Pi report ' .. rex.args.marker
assert(rex.call('client.keymap', { actions = {
  { name = action, title = title },
  { name = 'pi.describe', title = 'Describe Pi inbox ' .. rex.args.marker },
} }))

-- Match a fresh advertisement, not the invoking block or the last CLI client.
local function identify()
  local clients = assert(rex.call('client.list', {})).clients
  for _, client in ipairs(clients) do
    if client.info.kind == 'cli' and client.connection_state == 'connected' then
      local info = rex.call('client.inspect', { client_id = client.client_id })
      for _, item in ipairs(info and info.actions or {}) do
        if item.name == action and item.title == title then
          return client.client_id
        end
      end
    end
  end
  error('Pi client registration not found')
end

-- Pi watches the heartbeat and kills a stalled bridge. EOF means Pi exited.
local function ask_pi(frame)
  print(rex.json.encode(frame))
  local reply = rex.json.decode(assert(io.read('*l')))
  assert(reply.id == frame.id)
  return reply
end

local client = identify()
rex.on('client_perform_requested', function(_, event)
  if event.action == 'pi.describe' then
    local reply = ask_pi({ id = event.call_id, describe = true })
    rex.call('client.reply', { call_id = event.call_id, result = reply })
    return
  end
  if event.action ~= action then
    return
  end

  local args = event.args or {}
  local received = false
  if type(args) == 'table' and type(args.message) == 'string' and #args.message <= 16384
    and type(args.registration) == 'string' and #args.registration == 36 then
    local reply = ask_pi({ id = event.call_id, registration = args.registration, message = args.message })
    received = reply.received == true
  end
  -- A late reply can fail if the requester timed out. Never replay it.
  rex.call('client.reply', { call_id = event.call_id, result = { received = received } })
end)

rex.every(2, function()
  print('{}')
end)
print(rex.json.encode({ client = client }))
