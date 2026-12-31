/**
 * Random ids without Node built-ins so the orchestration core can run inside
 * the app's JS runtime as well as under Node.
 */
export function randomHex(bytes: number): string {
  const cryptoApi = (globalThis as { crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array } }).crypto;
  const values = new Uint8Array(bytes);
  if (cryptoApi?.getRandomValues) {
    cryptoApi.getRandomValues(values);
  } else {
    for (let index = 0; index < values.length; index += 1) {
      values[index] = Math.floor(Math.random() * 256);
    }
  }
  let out = "";
  for (const value of values) out += value.toString(16).padStart(2, "0");
  return out;
}

export function newAgentId(): string {
  return `agt_${randomHex(8)}`;
}

export function newIdentityId(): string {
  return `agn_${randomHex(8)}`;
}

export function newWorkspaceId(): string {
  return `ws_${randomHex(8)}`;
}

export function newScheduleId(): string {
  return randomHex(4);
}
