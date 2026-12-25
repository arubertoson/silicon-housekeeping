-- One short-lived Rex client per request. Its connection is the return address;
-- only the selected source's existing registration can complete this exchange.
local source = rex.args.source
local response = 'pi.merge.response'
assert(rex.call('client.keymap', { actions = {
  { name = response, title = 'Receive requested Pi thread brief' },
} }))

local function finish(result)
  print(rex.json.encode(result))
  rex.stop()
end

rex.on('client_perform_requested', function(_, event)
  local accepted = event.action == response and event.requester.client_id == source
  rex.call('client.reply', { call_id = event.call_id, result = { received = accepted } })
  if accepted then
    finish(event.args)
  end
end)

local reply = rex.call('client.perform', {
  client_id = source,
  action = 'pi.merge.request',
  timeout_ms = 3000,
  args = { registration = rex.args.registration },
})
if not reply or reply.performed_by ~= source or not reply.result or not reply.result.accepted then
  finish({ error = 'Source unavailable or busy. Nothing merged.' })
  return
end

-- A vanished source cannot deliver, even if a new Pi starts in the same block.
rex.every(2, function()
  local info = rex.call('client.inspect', { client_id = source })
  if not info or info.client.connection_state ~= 'connected' then
    finish({ error = 'Source disconnected. Nothing merged.' })
  end
end)
