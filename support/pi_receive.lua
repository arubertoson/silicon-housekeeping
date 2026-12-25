-- One Rex connection per Pi registration. Only this connection can reply.
local action = 'pi.receive'
local title = 'Receive Pi report ' .. rex.args.marker
assert(rex.call('client.keymap', {
  actions = {
    { name = action, title = title },
    { name = 'pi.describe', title = 'Describe Pi inbox ' .. rex.args.marker },
    { name = 'pi.launch', title = 'Accept an initial Pi prompt' },
    { name = 'pi.merge.request', title = 'Prepare a Pi thread brief' },
  },
}))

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

-- Only poll the local pipe during an export. Never keep a Rex action open
-- while a model runs: other clients must still be able to describe/send.
local function deliver(id, requester)
  local reply = ask_pi({ id = id, export_status = true })
  if reply.pending then
    rex.after(0.25, function()
      deliver(id, requester)
    end)
    return
  end
  -- The requester is a dedicated connection. Never redirect or retry.
  rex.call('client.perform', {
    client_id = requester,
    action = 'pi.merge.response',
    timeout_ms = 3000,
    args = { brief = reply.brief, error = reply.error },
  })
end

local client = identify()
rex.on('client_perform_requested', function(_, event)
  if event.action == 'pi.describe' then
    local reply = ask_pi({ id = event.call_id, describe = true })
    rex.call('client.reply', { call_id = event.call_id, result = reply })
    return
  end
  if event.action == 'pi.merge.request' then
    local requester = event.requester or {}
    local principal = requester.principal or {}
    local accepted = false
    if
      principal.transport == 'unix'
      and principal.uid == rex.args.uid
      and type(event.args) == 'table'
      and type(event.args.registration) == 'string'
      and #event.args.registration == 36
    then
      local reply = ask_pi({ id = event.call_id, export = true, registration = event.args.registration })
      accepted = reply.accepted == true
    end
    rex.call('client.reply', { call_id = event.call_id, result = { accepted = accepted } })
    if accepted then
      rex.after(0.25, function()
        deliver(event.call_id, requester.client_id)
      end)
    end
    return
  end
  local launch = event.action == 'pi.launch'
  local principal = (event.requester or {}).principal or {}
  if not launch and event.action ~= action then
    return
  end

  local args = event.args or {}
  local received = false
  if
    type(args) == 'table'
    and type(args.message) == 'string'
    and #args.message <= (launch and 900000 or 16384)
    and (not launch or (principal.transport == 'unix' and principal.uid == rex.args.uid and type(args.ticket) == 'string' and #args.ticket == 36))
    and type(args.registration) == 'string'
    and #args.registration == 36
  then
    local frame = { id = event.call_id, registration = args.registration, message = args.message }
    if launch then
      frame.ticket = args.ticket
      if type(args.title) == 'string' and #args.title <= 512 then
        frame.title = args.title
      end
    end
    local reply = ask_pi(frame)
    received = reply.received == true
  end
  -- A late reply can fail if the requester timed out. Never replay it.
  rex.call('client.reply', { call_id = event.call_id, result = { received = received } })
end)

rex.every(2, function()
  print('{}')
end)
print(rex.json.encode({ client = client }))
