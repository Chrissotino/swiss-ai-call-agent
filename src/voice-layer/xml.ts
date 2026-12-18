/** Strip invalid XML 1.0 characters. The TwiML builder handles escaping. */
export function sanitizeSpeechText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu, "");
}
