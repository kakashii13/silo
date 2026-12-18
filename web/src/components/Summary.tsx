import { lazy, Suspense } from 'react';
const ReactMarkdown = lazy(() => import('react-markdown'));
import remarkGfm from 'remark-gfm';
import { normalizeSummary } from '../../../src/summary';

export function Summary({ text }: { text: string }) {
  return (
    <div className="prose-silo leading-relaxed break-words [&_strong]:text-fg [&_li]:my-2 [&_p]:my-2">
      <Suspense fallback={<span>Preparando resumen…</span>}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['img','a']} unwrapDisallowed>
        {normalizeSummary(text)}
      </ReactMarkdown>
      </Suspense>
    </div>
  );
}
