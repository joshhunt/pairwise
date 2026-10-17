const digits = "0123456789abcdef";

export function createId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  let id = "";
  for (let index = 0; index < bytes.length; index++) {
    if (index === 4 || index === 6 || index === 8 || index === 10) {
      id += "-";
    }
    id += digits[bytes[index] >> 4] + digits[bytes[index] & 0x0f];
  }
  return id;
}
