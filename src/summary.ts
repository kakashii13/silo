// Algunos modelos dejan espacios dentro de los delimitadores de negrita.
export function normalizeSummary(text: string) {
  return text.replace(/\*\*[ \t]*([^*\n]+?)[ \t]*\*\*/g, (_, body: string) => '**' + body.trim() + '**');
}

export function spokenSummary(text: string) {
  return text.replace(/^[ \t]*(?:#{1,6}|[-*])\s+/gm, '').replace(/\*\*|__|\[\d+\]/g, '');
}

export function telegramSummary(text: string) {
  const chunks: string[] = [];
  let current = '';
  for (const line of normalizeSummary(text).split('\n')) {
    const points = Array.from(line);
    for (let i = 0; i < Math.max(1, points.length); i += 600) {
      const raw = points.slice(i, i + 600).join('').replace(/^[ \t]*[-*]\s+/, '• ');
      const escaped = raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const html = escaped.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/^#{1,6}\s+(.+)$/, '<b>$1</b>');
      if (current.length + html.length + 1 > 3900) {
        if (current.trim()) chunks.push(current.trim());
        current = '';
      }
      current += html + '\n';
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}
