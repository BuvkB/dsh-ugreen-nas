/**
 * Offline unit tests for dsh-ugreen-nas: endpoint normalization, the protobuf
 * wire codec, capability bookkeeping and the argument guards in tools.js.
 * No NAS connection needed; run via `npm test`.
 */
import { normalizeEndpoint, detectUgreenlinkId, resolveEndpoint, OpenCLIClient, unwrapOpenCLIResult } from '../lib/opencli.js'
import http from 'node:http'
import { encodeMessage, decodeMessage } from '../lib/protobuf.js'
import { Capabilities } from '../lib/capabilities.js'
import { TOOLS } from '../lib/tools.js'
import { normalizeAllowedRoots, isPathAllowed } from '../lib/paths.js'
import { readFileSync } from 'node:fs'

// gateway.js imports an optional DSH peer that is not installed in npm-only CI.
// Keep the gateway test meaningful locally and skip it in a bare runner.
let UgreenGateway
try {
  ({ UgreenGateway } = await import('../lib/gateway.js'))
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error
}

let passed = 0
let failed = 0
const check = (label, ok, detail = '') => {
  if (ok) { passed++; console.log('  ✓', label) }
  else { failed++; console.error('  ✗', label, detail) }
}
const throws = async (fn, marker = '') => {
  try { await fn(); return false }
  catch (error) { return String(error?.message ?? error).includes(marker) }
}

console.log('dsh-ugreen-nas unit tests')

// --- settings page layout ---
const clientSource = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
check('settings page fills host content width', clientSource.includes('.ugn-page { width: 100%; box-sizing: border-box; margin: 0; padding: 12px 0 28px;'))
check('settings page no longer caps at 720px', !clientSource.includes('max-width: 720px'))
check('capability grid uses four columns', clientSource.includes('.ugn-caps { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));'))

// --- normalizeEndpoint ---
check('bare IP gets :9443', normalizeEndpoint('192.168.1.10') === 'https://192.168.1.10:9443')
check('IP with port kept', normalizeEndpoint('192.168.1.10:5000') === 'https://192.168.1.10:5000')
check('hostname gets plain https', normalizeEndpoint('nas.example.com') === 'https://nas.example.com')
check('trailing slash stripped', normalizeEndpoint('https://nas.example.com/') === 'https://nas.example.com')
check('protocol-relative host kept', normalizeEndpoint('//nas.example.com') === 'https://nas.example.com')
check('bad scheme rejected', await throws(() => normalizeEndpoint('htp://nas.example.com'), 'NAS 地址格式不正确'))
check('ug.link short link keeps path', normalizeEndpoint('ug.link/mynas123') === 'https://ug.link/mynas123')
check('UGREENlink web URL collapses to root', normalizeEndpoint('https://mynas123.cn23.ug.link/desktop/?os=ugospro') === 'https://mynas123.cn23.ug.link')
check('DDNS web URL collapses to root', normalizeEndpoint('nas.example.com/desktop/?os=ugospro') === 'https://nas.example.com')
check('https IP gets default 9443', normalizeEndpoint('https://192.168.1.10') === 'https://192.168.1.10:9443')
check('explicit https IP port wins', normalizeEndpoint('https://192.168.1.10:443') === 'https://192.168.1.10')
check('bare IPv6 gets default 9443', normalizeEndpoint('[fd00::1]') === 'https://[fd00::1]:9443')

// --- UGREENlink ID detection / resolution ---
check('bare UGREENlink ID detected', detectUgreenlinkId('mynas123')?.alias === 'mynas123' && detectUgreenlinkId('mynas123')?.kind === 'bare')
check('short link ID detected', detectUgreenlinkId('https://ug.link/mynas123')?.alias === 'mynas123' && detectUgreenlinkId('https://ug.link/mynas123')?.kind === 'short')
check('short link with desktop suffix detected', detectUgreenlinkId('https://ug.link/mynas123/desktop')?.alias === 'mynas123')
check('regional UGREENlink host is not an ID', detectUgreenlinkId('https://mynas123.cn23.ug.link') === null)
check('localhost is not a UGREENlink ID', detectUgreenlinkId('localhost') === null)
check('DDNS host is not a UGREENlink ID', detectUgreenlinkId('nas.example.com') === null)
{
  const missingLookup = async () => { throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }) }
  const okFetch = async () => ({ ok: true, status: 200, json: async () => ({ code: 200, data: { alias: 'mynas123', relayDomain: 'cn23.ug.link' } }) })
  check('resolves bare ID through UGREENlink API', await resolveEndpoint('mynas123', { fetchImpl: okFetch, lookupImpl: missingLookup }) === 'https://mynas123.cn23.ug.link')
  check('resolves official short link', await resolveEndpoint('https://ug.link/mynas123', { fetchImpl: okFetch, lookupImpl: missingLookup }) === 'https://mynas123.cn23.ug.link')
  let fetched = 0
  const countingFetch = async () => { fetched++; return okFetch() }
  check('direct UGREENlink host bypasses lookup', await resolveEndpoint('https://mynas123.cn23.ug.link', { fetchImpl: countingFetch }) === 'https://mynas123.cn23.ug.link' && fetched === 0)
  check('local hostname bypasses UGREENlink lookup', await resolveEndpoint('nas', { fetchImpl: countingFetch, lookupImpl: async () => ({ address: '192.168.1.10', family: 4 }) }) === 'https://nas' && fetched === 0)
  const missingFetch = async () => ({ ok: true, status: 200, json: async () => ({ code: 7022, msg: 'UGREENlink ID不存在' }) })
  check('unknown UGREENlink ID fails clearly', await throws(() => resolveEndpoint('no-such-id', { fetchImpl: missingFetch, lookupImpl: missingLookup }), '既不是可解析的局域网主机'))
}

// --- HTTP redirect following ---
{
  const seen = []
  const targetServer = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      seen.push({ method: req.method, auth: req.headers.authorization, body: Buffer.concat(chunks).toString() })
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('redirect-ok')
    })
  })
  await new Promise((resolve) => targetServer.listen(0, '127.0.0.1', resolve))
  const targetPort = targetServer.address().port
  const redirectServer = http.createServer((req, res) => {
    res.writeHead(302, { Location: 'http://127.0.0.1:' + targetPort + '/final' })
    res.end()
  })
  await new Promise((resolve) => redirectServer.listen(0, '127.0.0.1', resolve))
  const redirectPort = redirectServer.address().port
  const client = new OpenCLIClient({ endpoint: 'http://127.0.0.1:' + redirectPort, token: 'secret', timeoutMs: 3000 })
  const response = await client.request(new URL('http://127.0.0.1:' + redirectPort + '/start'), {
    Authorization: 'Bearer secret', 'Content-Type': 'text/plain', 'Content-Length': '4',
  }, Buffer.from('ping'))
  check('follows HTTP redirect', response.statusCode === 200 && response.body.toString() === 'redirect-ok')
  check('redirect keeps POST body', seen[0]?.method === 'POST' && seen[0]?.body === 'ping')
  check('cross-host redirect drops Authorization', seen[0]?.auth === undefined)
  client.httpAgent.destroy()
  client.httpsAgent.destroy()
  await new Promise((resolve) => redirectServer.close(resolve))
  await new Promise((resolve) => targetServer.close(resolve))
}

// --- OpenCLI result unwrap / directory whitelist ---
check('unwraps OpenCLI {value,raw,headers}', unwrapOpenCLIResult({ value: { ok: 1 }, raw: Buffer.from([1]) }).ok === 1)
check('passes through plain values', unwrapOpenCLIResult({ ok: 2 }).ok === 2)
check('normalizes roots from multiline text', normalizeAllowedRoots('/volume1/a,/volume1/b\n/volume1/c/').join() === '/volume1/a,/volume1/b,/volume1/c')
check('root prefix boundary respected', isPathAllowed('/volume1/ab', ['/volume1/a']) === false && isPathAllowed('/volume1/a/b', ['/volume1/a']) === true)
check('empty whitelist allows all', isPathAllowed('/anywhere', []) === true)
check('relative path rejected by whitelist', isPathAllowed('relative/path', ['/volume1']) === false)

// --- protobuf round-trip ---
const catalog = {
  enums: { 'demo.Color': ['RED', 'GREEN'] },
  messages: {
    'demo.Inner': { fields: [
      { name: 'name', number: 1, type: 'STRING' },
      { name: 'size', number: 2, type: 'INT64' },
    ] },
    'demo.Outer': { fields: [
      { name: 'flag', number: 1, type: 'BOOL' },
      { name: 'color', number: 2, type: 'ENUM', typeName: '.demo.Color' },
      { name: 'tags', number: 3, type: 'STRING', repeated: true },
      { name: 'inner', number: 4, type: 'MESSAGE', typeName: '.demo.Inner' },
      { name: 'meta', number: 5, type: 'MESSAGE', typeName: '.demo.MetaEntry', repeated: true },
      { name: 'big', number: 6, type: 'INT64' },
    ] },
    'demo.MetaEntry': { mapEntry: true, fields: [
      { name: 'key', number: 1, type: 'STRING' },
      { name: 'value', number: 2, type: 'STRING' },
    ] },
  },
}
const round = decodeMessage(catalog, 'demo.Outer', encodeMessage(catalog, 'demo.Outer', {
  flag: true, color: 'GREEN', tags: ['a', 'b'], inner: { name: 'x', size: 42 },
  meta: { k1: 'v1', k2: 'v2' }, big: '9007199254740993',
}))
check('bool round-trip', round.flag === true)
check('enum round-trip by name', round.color === 'GREEN')
check('repeated string round-trip', round.tags.join() === 'a,b' && round.tags.length === 2)
check('nested message round-trip', round.inner?.name === 'x' && Number(round.inner?.size) === 42)
check('map round-trip', round.meta?.k1 === 'v1' && round.meta?.k2 === 'v2')
check('int64 beyond safe range stays string', round.big === '9007199254740993')

// --- capabilities ---
{
  let probes = 0
  const caps = new Capabilities({
    configured: () => true,
    probe: async (p) => {
      probes++
      if (p.service === 'storage.Storage') { const e = new Error('denied'); e.status = 403; throw e }
      if (p.service === 'ctlserv.Internal') { const e = new Error('nope'); e.status = 401; throw e }
    },
  })
  const snap = await caps.refresh()
  check('403 probe marked denied', snap.groups.storage === 'denied')
  check('401 probe marks auth invalid', snap.auth === 'invalid' && snap.groups.ctl === 'unknown')
  check('other groups granted', Object.values(snap.groups).filter((s) => s === 'granted').length === 6, JSON.stringify(snap.groups))
  const before = probes
  await caps.refresh()
  check('fresh cache skips re-probe', probes === before)
  await caps.refresh({ force: true })
  check('forced refresh re-probes', probes === before * 2)
  check('isReady denies denied group', caps.isReady('storage') === false && caps.isReady('app') === true)
  check('isReady keeps tool with different permission visible', caps.isReady('storage', { permission: 'storage.pool.list' }) === true)
  check('isReady still hides tool matching probe permission', caps.isReady('storage', { permission: 'storage.disk.list' }) === false)
}

// --- tools argument handling ---
const makeMock = (handler) => {
  const calls = []
  const call = async (group, service, method, request) => {
    calls.push({ group, service, method, request })
    return handler ? handler({ call: calls[calls.length - 1], index: calls.length }) : {}
  }
  call.stream = async (group, service, method, request) => {
    calls.push({ group, service, method, request })
    return handler ? handler({ call: calls[calls.length - 1], index: calls.length }) : []
  }
  return { calls, call }
}
const tool = (name) => TOOLS.find((t) => t.name === name)

{
  const { calls, call } = makeMock()
  await tool('ugreen_app_install').run({ ids: 'com.demo.app' }, call)
  check('app install uses InstallStream', calls[0].method === 'InstallStream')
  check('single-string ids wrapped', calls[0].request.ids.join() === 'com.demo.app' && calls[0].request.ids.length === 1)
}
{
  const { calls, call } = makeMock()
  await tool('ugreen_download_pause').run({ taskIds: 7 }, call)
  check('single-number taskIds wrapped', calls[0].request.task_ids.join() === '7' && calls[0].request.task_ids.length === 1)
}
{
  const { calls, call } = makeMock()
  await tool('ugreen_app_install').run({ ids: ['a', 'b'] }, call)
  check('array ids preserved', calls[0].request.ids.join() === 'a,b' && calls[0].request.ids.length === 2)
}
{
  const { call } = makeMock()
  check('quota set without quotaGb rejected', await throws(() => tool('ugreen_file_quota_set').run({ path: '/x' }, call), 'quotaGb'))
  check('quota set needs execute permission', tool('ugreen_file_quota_set').permission === 'filemgr_set_quota')
}
{
  check('task metrics declares all metric permissions', tool('ugreen_task_metrics').permissions?.length === 8)
  check('docker check declares all three check permissions', tool('ugreen_docker_check').permissions?.length === 3)
  check('storage info declares pool/volume permissions', tool('ugreen_storage_info').permissions?.includes('storage.pool.list') && tool('ugreen_storage_info').permissions?.includes('storage.volume.list'))
  check('tag link declares add/delete tag permissions', tool('ugreen_file_tag_link').permissions?.includes('filemgr_delete_tag'))
}
{
  const { call } = makeMock()
  check('chtimes without timestamps rejected', await throws(() => tool('ugreen_file_chtimes').run({ path: '/x' }, call), 'atime'))
}
{
  const { calls, call } = makeMock(({ call: c }) => {
    if (c.method === 'Stat') return { stat: { atime: 111, mtime: 222 } }
    return {}
  })
  await tool('ugreen_file_chtimes').run({ path: '/x', mtime: 1700000000 }, call)
  const write = calls.find((c) => c.method === 'Chtimes')
  check('chtimes mtime-only fills atime from Stat', calls[0]?.method === 'Stat'
    && write?.request.atime === 111 && write?.request.mtime === 1700000000)
}
{
  const { calls, call } = makeMock(({ call: c }) => {
    if (c.method === 'Stat') return { stat: { atime: 111, mtime: 222 } }
    return {}
  })
  await tool('ugreen_file_chtimes').run({ path: '/x', atime: 1700000000 }, call)
  const write = calls.find((c) => c.method === 'Chtimes')
  check('chtimes atime-only fills mtime from Stat', write?.request.atime === 1700000000 && write?.request.mtime === 222)
}
{
  const { call } = makeMock(({ call: c }) => {
    if (c.method === 'Stat') { const error = new Error('denied'); error.status = 403; throw error }
    return {}
  })
  const message = await tool('ugreen_file_chtimes').run({ path: '/x', mtime: 1700000000 }, call).then(() => '', (error) => error.message)
  check('chtimes partial needs Stat permission or both timestamps', message.includes('filemgr_list_and_attr'))
}
{
  const { calls, call } = makeMock(({ call: c }) => c.method === 'GetOsIdentity' ? { system_version: '1.2', model: 'DXP' } : {})
  const out = JSON.parse(await tool('ugreen_system_info').run({}, call))
  check('system info avoids unavailable device methods', !calls.some((c) => c.method === 'GetDeviceBasicInfo' || c.method === 'GetSystemInformation'))
  check('system info returns identity', out.identity?.model === 'DXP')
}
{
  const { call } = makeMock(() => ({ value: '[{"name":"sda","status":"GOOD"}]' }))
  const out = JSON.parse(await tool('ugreen_storage_smart').run({}, call))
  check('storage smart parses JSON payload', Array.isArray(out) && out[0].name === 'sda')
}
{
  const { call } = makeMock(() => ({ result: [{ image_name: 'nginx' }] }))
  const out = JSON.parse(await tool('ugreen_docker_image_list').run({}, call))
  check('docker image list unwraps result array', Array.isArray(out) && out[0].image_name === 'nginx')
}
{
  const { calls, call } = makeMock()
  await tool('ugreen_file_mkdir').run({ path: '/x' }, call)
  check('mkdir defaults to non-recursive', calls[0]?.request.make_all === false)
  await tool('ugreen_file_mkdir').run({ path: '/x', makeAll: true }, call)
  check('mkdir explicit makeAll=true', calls[1]?.request.make_all === true)
}
{
  const { calls, call } = makeMock()
  await tool('ugreen_file_share_mkdir').run({ volume: 'volume1', name: 'demo' }, call)
  check('share mkdir defaults recycle off', calls[0]?.request.enable_recycle === false)
  await tool('ugreen_file_share_mkdir').run({ volume: 'volume1', name: 'demo', enableRecycle: true }, call)
  check('share mkdir explicit recycle on', calls[1]?.request.enable_recycle === true)
}
{
  const { calls, call } = makeMock()
  await tool('ugreen_file_tag_list').run({}, call)
  check('tag list defaults uid 1000', calls[0]?.method === 'getUserTag' && calls[0].request.value === 1000)
  await tool('ugreen_file_tag_list').run({ uid: 1006 }, call)
  check('tag list accepts explicit uid', calls[1]?.request.value === 1006)
}
{
  const { calls, call } = makeMock(({ call: c }) => c.method === 'GetIfaceList' ? { ifaces: [{ interface: 'eth0' }] } : { general: {} })
  const out = JSON.parse(await tool('ugreen_network_info').run({}, call))
  const ifaceCall = calls.find((c) => c.method === 'GetIfaceList')
  check('network info requests all interfaces', ifaceCall?.request.value === 'all')
  check('network info unwraps ifaces', Array.isArray(out.ifaces) && out.ifaces[0].interface === 'eth0')
}
{
  const { call } = makeMock(({ call: c }) => {
    if (c.method === 'PoolList' || c.method === 'VolumeList') throw new Error('denied')
    return { list: [{ name: 'sda' }] }
  })
  const out = JSON.parse(await tool('ugreen_storage_info').run({}, call))
  check('storage info degrades when pool/volume denied', out.disks.length === 1 && out.pools === undefined && out.volumes === undefined)
}
{
  const { call } = makeMock()
  check('port check without port rejected', await throws(() => tool('ugreen_docker_check').run({ check: 'port' }, call), '端口号'))
  check('dir check without dir rejected', await throws(() => tool('ugreen_docker_check').run({ check: 'dir' }, call), '目录路径'))
}
{
  const chunk = Buffer.alloc(1048576, 65).toString('base64')
  const { calls, call } = makeMock(() => ({ data: chunk, eof: false }))
  const message = await tool('ugreen_file_write').run({ path: '/big', content: 'x', mode: 'append' }, call).then(() => '', (error) => error.message)
  check('append beyond 8MB rejected', message.includes('8MB'), message)
  check('append guard never writes', !calls.some((c) => c.method === 'WriteFile'))
}
{
  const { calls, call } = makeMock(({ call: c }) => {
    if (c.method === 'ReadFile') { const e = new Error('not found'); e.status = 404; throw e }
    if (c.method === 'CreateFile') return { stat: { size: 2 } }
    return {}
  })
  await tool('ugreen_file_write').run({ path: '/new', content: 'hi', mode: 'append' }, call)
  const created = calls.find((c) => c.method === 'CreateFile')
  check('append to missing file creates via CreateFile', Boolean(created)
    && created.request.path === '/new'
    && Buffer.from(created.request.content, 'base64').toString() === 'hi'
    && created.request.exclusive === true)
  check('append to missing file never calls WriteFile', !calls.some((c) => c.method === 'WriteFile'))
}
{
  // append 竞态：ReadFile 判定不存在后目标被别处创建，必须重读并拼接，不能覆盖。
  const { calls, call } = makeMock(({ call: c, index }) => {
    if (index === 1 && c.method === 'ReadFile') { const e = new Error('not found'); e.status = 404; throw e }
    if (index === 2 && c.method === 'CreateFile') { const e = new Error('Err - code: 1327, message: A folder with the same name exists'); e.status = 409; throw e }
    if (c.method === 'ReadFile') return { data: Buffer.from('OLD').toString('base64'), eof: true, bytes_read: 3 }
    if (c.method === 'WriteFile') return { bytes_written: 6 }
    return {}
  })
  const out = JSON.parse(await tool('ugreen_file_write').run({ path: '/append-race', content: 'NEW', mode: 'append' }, call))
  const write = calls.find((c) => c.method === 'WriteFile')
  check('append race re-reads and appends', calls.map((c) => c.method).join() === 'ReadFile,CreateFile,ReadFile,WriteFile')
  check('append race preserves external content', Boolean(write) && Buffer.from(write.request.content, 'base64').toString() === 'OLDNEW' && out.created === false)
}
// --- 0.4.5: ugreen_file_write 新建文件走 CreateFile（Issue #3）---
{
  const { calls, call } = makeMock(({ call: c }) => {
    if (c.method === 'WriteFile') {
      const error = new Error('Err - code: 1302, message: Path does not exist')
      error.status = 404
      throw error
    }
    return { stat: { size: 2 } }
  })
  const out = JSON.parse(await tool('ugreen_file_write').run({ path: '/new', content: 'hi' }, call))
  check('new file retries via CreateFile after 1302', calls.map((c) => c.method).join() === 'WriteFile,CreateFile')
  check('CreateFile is exclusive and carries content', calls[1]?.request.exclusive === true
    && Buffer.from(calls[1]?.request.content || '', 'base64').toString() === 'hi')
  check('new file result reports created=true', out.created === true && out.bytes === 2 && out.bytesWritten === 2)
}
{
  const { calls, call } = makeMock(({ call: c }) => (c.method === 'WriteFile' ? { bytes_written: 2, stat: { size: 2 } } : {}))
  const out = JSON.parse(await tool('ugreen_file_write').run({ path: '/existing', content: 'hi' }, call))
  check('existing file stays on WriteFile only', calls.map((c) => c.method).join() === 'WriteFile' && out.created === false)
}
{
  const { calls, call } = makeMock(({ call: c, index }) => {
    if (index === 1 && c.method === 'WriteFile') {
      const error = new Error('Err - code: 1302, message: Path does not exist')
      error.status = 404
      throw error
    }
    if (c.method === 'CreateFile') {
      const error = new Error('Err - code: 1327, message: A folder with the same name exists')
      error.status = 409
      throw error
    }
    return { bytes_written: 2 }
  })
  const out = JSON.parse(await tool('ugreen_file_write').run({ path: '/race', content: 'hi' }, call))
  check('CreateFile race falls back to WriteFile', calls.map((c) => c.method).join() === 'WriteFile,CreateFile,WriteFile')
  check('race fallback reports created=false', out.created === false)
}
{
  const { calls, call } = makeMock(({ call: c }) => {
    if (c.method === 'WriteFile') { const error = new Error('method not found'); error.status = 404; throw error }
    return {}
  })
  const surfaced = await tool('ugreen_file_write').run({ path: '/x', content: 'y' }, call).then(() => false, () => true)
  check('unrelated 404 never creates a duplicate file', surfaced && !calls.some((c) => c.method === 'CreateFile'))
}
// --- 0.4.5: ugreen_file_move copy/type 方向修复（Issue #4）---
{
  const { calls, call } = makeMock()
  await tool('ugreen_file_move').run({ src: '/a', dstDir: '/b' }, call)
  check('move default maps to type=true (MOVE)', calls[0]?.request.type === true)
}
{
  const { calls, call } = makeMock()
  await tool('ugreen_file_move').run({ src: '/a', dstDir: '/b', copy: true, overwrite: true }, call)
  check('copy=true maps to type=false (COPY)', calls[0]?.request.type === false)
  check('overwrite still maps to cover=true', calls[0]?.request.cover === true)
}
{
  const { calls, call } = makeMock(({ call: c }) => {
    if (c.method === 'ReadFile') return { data: Buffer.from('AAAA').toString('base64'), eof: true, bytes_read: 4 }
    return {}
  })
  await tool('ugreen_file_write').run({ path: '/existing', content: 'BBBB', mode: 'append' }, call)
  const write = calls.find((c) => c.method === 'WriteFile')
  check('append preserves existing content', Boolean(write) && Buffer.from(write.request.content, 'base64').toString() === 'AAAABBBB')
}
{
  const { calls, call } = makeMock(({ call: c }) => {
    if (c.method === 'ReadFile') { const e = new Error('denied'); e.status = 403; throw e }
    return {}
  })
  const surfaced = await tool('ugreen_file_write').run({ path: '/denied', content: 'x', mode: 'append' }, call).then(() => false, (error) => error.status === 403)
  check('append read failure surfaces instead of overwriting', surfaced && !calls.some((c) => c.method === 'WriteFile'))
}
{
  const { call } = makeMock(() => ({ data: Buffer.from('ok' + String.fromCharCode(0) + 'bad').toString('base64'), eof: true, bytes_read: 7 }))
  const out = JSON.parse(await tool('ugreen_file_read').run({ path: '/f' }, call))
  check('nul byte forces base64 branch', Boolean(out.base64) && out.text === undefined)
}
{
  const binary = Buffer.from([0xAB, 0xAB, 0xCD, 0xEF])
  const { call } = makeMock(() => ({ data: binary.toString('base64'), eof: true, bytes_read: binary.length }))
  const out = JSON.parse(await tool('ugreen_file_read').run({ path: '/bin' }, call))
  check('invalid UTF-8 binary stays base64', out.base64 === binary.toString('base64') && out.text === undefined)
}
{
  const { call } = makeMock(() => ({ data: Buffer.from('中文 ok' + String.fromCharCode(10)).toString('base64'), eof: true, bytes_read: 10 }))
  const out = JSON.parse(await tool('ugreen_file_read').run({ path: '/f' }, call))
  check('utf8 text stays printable', out.text === '中文 ok' + String.fromCharCode(10))
}

{
  const { call } = makeMock(() => ({ data: Buffer.from('hello').toString('base64'), eof: true, bytes_read: 5 }))
  const out = JSON.parse(await tool('ugreen_file_read').run({ path: '/f' }, call))
  check('file read returns decoded content', out.text === 'hello' && out.bytesRead === 5)
}
{
  const { call } = makeMock(() => ({
    data: { file_list: { top_path: '/volume1', total: 1, files: [{ name: 'a.txt', path: '/volume1/a.txt' }] } },
  }))
  const out = JSON.parse(await tool('ugreen_file_list').run({ path: '/volume1' }, call))
  check('file list returns entries', out.entries.length === 1 && out.topPath === '/volume1')
}
{
  const { call } = makeMock()
  call.allowedRoots = ['/volume1/work']
  call.guardPath = (value, label) => { if (!isPathAllowed(value, call.allowedRoots)) throw new Error(label + ' outside whitelist') }
  check('file read rejects path outside whitelist', await throws(() => tool('ugreen_file_read').run({ path: '/volume1/private/x' }, call), 'outside whitelist'))
  check('file read allows path inside whitelist', await tool('ugreen_file_read').run({ path: '/volume1/work/x' }, call).then(() => true, () => false))
}

// --- settings gateway: save and unbind ---
if (UgreenGateway) {
  let settings = {
    endpoint: 'https://nas.example.com',
    accessToken: 'test-token',
    timeoutMs: 15000,
    rejectUnauthorized: false,
    mode: 'full',
    accessLevel: 'admin',
    confirmMode: 'ask',
    allowedRoots: [],
  }
  const gateway = Object.create(UgreenGateway.prototype)
  gateway.owner = {
    getSettings: () => ({ ...settings, hasToken: () => Boolean(settings.accessToken) }),
    update: async (patch) => { settings = { ...settings, ...patch } },
  }
  const saved = await gateway.save('https://nas.example.com', '', 15000, false, 'full', ['/volume1/work'], 'ask', 'user')
  check('gateway saves whitelist and role', saved.allowedRoots.join() === '/volume1/work' && saved.accessLevel === 'user' && saved.confirmMode === 'ask')
  const scoped = await gateway.save('https://nas.example.com', '', 15000, false, 'full', [], 'ask', 'admin', 'session')
  check('gateway saves approval scope', scoped.confirmScope === 'session', JSON.stringify(scoped))
  const badScope = await gateway.save('https://nas.example.com', '', 15000, false, 'full', [], 'ask', 'admin', 'nonsense')
  check('gateway rejects unknown approval scope', badScope.confirmScope === 'session', JSON.stringify(badScope))
  await gateway.unbind()
  check('gateway unbind clears token and endpoint', settings.accessToken === '' && settings.endpoint === '')
} else {
  console.log('  (dsh-typert-protocol unavailable; gateway test skipped)')
}
// --- 0.4.3 regression coverage ---
{
  const { call } = makeMock()
  check('task metrics unknown metric rejected', await throws(() => tool('ugreen_task_metrics').run({ metric: 'nope' }, call), '未知指标'))
}
{
  const { call } = makeMock()
  call.allowedRoots = ['/volume1/work']
  call.guardPath = (value, label) => { if (!isPathAllowed(value, call.allowedRoots)) throw new Error(label + ' outside whitelist') }
  check('rename rejects newName escaping whitelist', await throws(() => tool('ugreen_file_rename').run({ dir: '/volume1/work', oldName: 'a.txt', newName: '../../secret/b' }, call), 'outside whitelist'))
  check('rename allows newName inside whitelist', await tool('ugreen_file_rename').run({ dir: '/volume1/work', oldName: 'a.txt', newName: 'b.txt' }, call).then(() => true, () => false))
}

// --- 批量删除（issue #7：一次调用删多个，减少审批次数）---
{
  const { calls, call } = makeMock()
  const out = JSON.parse(await tool('ugreen_file_delete').run({ paths: ['/volume1/a', '/volume1/b'] }, call))
  check('batch delete calls DelPath per path', calls.length === 2 && calls.every((entry) => entry.method === 'DelPath'))
  check('batch delete reports counts', out.deleted === 2 && out.failed === 0 && out.results.length === 2)
}
{
  const { calls, call } = makeMock()
  await tool('ugreen_file_delete').run({ path: '/volume1/single' }, call)
  check('single delete keeps flat response', calls.length === 1 && calls[0].request.path === '/volume1/single')
}
{
  const { call } = makeMock()
  check('delete without path or paths rejected', await throws(() => tool('ugreen_file_delete').run({}, call), '缺少参数'))
  check('delete requires a path or paths parameter', Boolean(tool('ugreen_file_delete').parameters.paths) && !tool('ugreen_file_delete').parameters.path.required)
}
{
  let attempt = 0
  const { call } = makeMock(() => {
    attempt++
    if (attempt === 2) throw new Error('NAS 拒绝')
    return {}
  })
  const out = JSON.parse(await tool('ugreen_file_delete').run({ paths: ['/volume1/a', '/volume1/b', '/volume1/c'] }, call))
  check('batch delete keeps going after one failure', out.deleted === 2 && out.failed === 1 && out.results[1].ok === false)
}
{
  const loose = {
    enums: {},
    messages: {
      'demo.Brief': { fields: [
        { name: 'id', number: 1, type: 'STRING' },
        { name: 'names', number: 2, type: 'MESSAGE', typeName: '.demo.Brief.NameI18nMapEntry', repeated: true },
      ] },
      // Registered WITHOUT the mapEntry flag, like appinfo.AppBrief.NameI18nMapEntry in the shipped catalog.
      'demo.Brief.NameI18nMapEntry': { fields: [
        { name: 'key', number: 1, type: 'STRING' },
        { name: 'value', number: 2, type: 'STRING' },
      ] },
    },
  }
  const wire = encodeMessage(loose, 'demo.Brief', { id: 'x', names: { 'zh-CN': '名' } })
  const round = decodeMessage(loose, 'demo.Brief', wire)
  check('flagless map encodes as key/value entries', round.names?.[0]?.key === 'zh-CN' && round.names?.[0]?.value === '名')
  check('encodeMessage throws on unknown type', await throws(() => encodeMessage(loose, 'demo.Missing', {}), 'unknown message type'))
}
{
  let probes = 0
  const caps = new Capabilities({
    configured: () => true,
    probe: async () => { probes++; const e = new Error('down'); e.code = 'network'; throw e },
  })
  const snap = await caps.refresh()
  check('all-network-failure reports auth unknown', snap.auth === 'unknown' && Object.values(snap.groups).every((s) => s === 'unknown'))
  const before = probes
  await caps.refresh()
  check('unknown auth is not fresh and re-probes', probes === before * 2)
}
{
  const { WebSocketServer } = await import('ws')
  const streamCatalog = {
    enums: {},
    messages: {
      'demo.Item': { fields: [{ name: 'name', number: 1, type: 'STRING' }] },
      'demo.StreamReq': { fields: [] },
    },
    services: { 'demo.Stream': { name: 'demo.Stream', methods: { Pull: { name: 'Pull', input: '.demo.StreamReq', output: '.demo.Item' } } } },
  }
  const frame = (type, payload) => Buffer.concat([Buffer.from([type]), payload])
  const server = new WebSocketServer({ port: 0 })
  await new Promise((resolve) => server.on('listening', resolve))
  const port = server.address().port
  let mode = 'status'
  server.on('connection', (sock) => {
    sock.on('message', () => {})
    sock.send(frame(0x01, encodeMessage(streamCatalog, 'demo.Item', { name: 'a' })))
    if (mode === 'status') sock.send(frame(0x13, Buffer.alloc(0)))
    else sock.close(1000)
  })
  const streamClient = new OpenCLIClient({ endpoint: `http://127.0.0.1:${port}`, token: 't', timeoutMs: 3000 })
  const ok = await streamClient.callStream({ socketId: 's', service: 'demo.Stream', method: 'Pull', request: {}, catalog: streamCatalog })
  check('stream with STATUS frame resolves', ok.length === 1 && ok[0].name === 'a')
  mode = 'drop'
  check('clean close without STATUS fails closed', await throws(() => streamClient.callStream({ socketId: 's', service: 'demo.Stream', method: 'Pull', request: {}, catalog: streamCatalog }), '未收到 STATUS'))
  await new Promise((resolve) => server.close(resolve))
}
console.log(`${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
