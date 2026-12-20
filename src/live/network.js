import { isIPv6 } from 'node:net'

/**
 * Whom to count an address under. A home with IPv6 gets at least 2^64 addresses, so counting them one by one
 * limits nobody. They are counted by their first 64 bits instead. IPv4 addresses are counted as they are.
 */
export function networkOf(address) {
  if (!isIPv6(address)) return address
  const plain = address.split('%')[0] // "%eth0" names the network card it came in on
  const mapped = plain.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
  if (mapped) return mapped[1] // an IPv4 visitor on a server that listens to both

  const [left, right] = plain.split('::')
  const groups = left ? left.split(':') : []
  if (right !== undefined) {
    const after = right ? right.split(':') : []
    const size = after.length + (right.includes('.') ? 1 : 0) // a dotted ending is two groups
    groups.push(...Array(8 - groups.length - size).fill('0'), ...after)
  }
  return groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':') + '::/64'
}
