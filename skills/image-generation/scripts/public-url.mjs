/** Reject private download destinations; callers may supply their own localized diagnostics. */
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
const text = (value, vars) => vars ? value.replace(/\{(\w+)\}/g, (match, key) => String(vars[key] ?? match)) : value

function isPrivateV4(address) {
  if (isIP(address) !== 4) return false
  const [a, b, c] = address.split('.').map(Number)
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && c === 0)
    || (a === 192 && b === 0 && c === 2)
    || (a === 192 && b === 88 && c === 99)
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113)
}

/** Parse an IPv6 literal into eight 16-bit groups; embedded dotted IPv4 is normalized. */
function parseIPv6(address) {
  let value = address.toLowerCase()
  const zone = value.indexOf('%')
  if (zone !== -1) value = value.slice(0, zone)
  const lastColon = value.lastIndexOf(':')
  if (value.includes('.')) {
    const v4 = value.slice(lastColon + 1)
    if (isIP(v4) !== 4) return null
    const [a, b, c, d] = v4.split('.').map(Number)
    value = `${value.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const parts = value.split('::')
  if (parts.length > 2) return null
  const head = parts[0] ? parts[0].split(':') : []
  let tail = parts.length === 2 && parts[1] ? parts[1].split(':') : []
  if (parts.length === 1) {
    if (head.length !== 8) return null
  } else {
    const missing = 8 - head.length - tail.length
    if (missing < 1) return null
    tail = [...Array(missing).fill('0'), ...tail]
  }
  const groups = [...head, ...tail]
  if (groups.length !== 8) return null
  const values = []
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null
    values.push(parseInt(group, 16))
  }
  return values
}

function isPrivateAddress(address) {
  const clean = String(address).split('%')[0]
  const family = isIP(clean)
  if (family === 4) return isPrivateV4(clean)
  if (family !== 6) return false
  const g = parseIPv6(clean)
  if (!g) return true
  // :: and ::1, plus deprecated IPv4-compatible ::/96 addresses.
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) return true
  // Discard-only prefix 100::/64 (RFC 6666).
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true
  // Unique local fc00::/7.
  if ((g[0] & 0xfe00) === 0xfc00) return true
  // Link-local fe80::/10 and deprecated site-local fec0::/10.
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true
  // Multicast ff00::/8.
  if ((g[0] & 0xff00) === 0xff00) return true
  const embeddedV4 = () => `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`
  // IPv4-mapped ::ffff:0:0/96 and IPv4-translated ::ffff:0:0:0/96.
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) return isPrivateV4(embeddedV4())
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) return isPrivateV4(embeddedV4())
  // NAT64 well-known prefix 64:ff9b::/96 and local-use prefix 64:ff9b:1::/48.
  if (g[0] === 0x0064 && g[1] === 0xff9b && ((g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) || g[2] === 0x0001)) return true
  // 6to4 2002::/16 embeds an IPv4 address in groups 1 and 2.
  if (g[0] === 0x2002) return isPrivateV4(`${g[1] >> 8}.${g[1] & 255}.${g[2] >> 8}.${g[2] & 255}`)
  // Documentation prefix 2001:db8::/32.
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true
  return false
}

/** 粘贴的链接可能来自任何地方，不能让它访问本机或内网服务。 */
export async function assertPublicUrl(raw, translate = text) {
  const tr = translate
  const url = new URL(raw)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(tr('只支持 http 和 https 链接'))
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) throw new Error(tr('不能抓取本机地址'))
  const records = isIP(host) ? [{ address: host }] : await lookup(host, { all: true })
  if (records.some(record => isPrivateAddress(record.address))) throw new Error(tr('不能抓取内网地址'))
  return url
}
