// Plain JSON tool responses share the PI envelope. Rich text, images and
// driver-specific metadata retain their own result projections.
export function jsonToolResult(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], details: {} };
}
