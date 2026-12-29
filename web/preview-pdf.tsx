import { useEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { Button, Frame } from './design';
import { Icon } from './icons';
import { useUi } from './preferences';

GlobalWorkerOptions.workerSrc = worker;

export default function Pdf({ bytes }: { bytes: Uint8Array }) {
  const { t } = useUi();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let live = true;
    const job = getDocument({ data: bytes.slice(), useWasm: false, maxImageSize: 16000000 });
    job.promise.then(doc => { if (live) setPdf(doc); }, () => { if (live) fail(true); });
    return () => { live = false; void job.destroy(); };
  }, [bytes]);
  useEffect(() => {
    if (!pdf) return;
    let live = true;
    let cancel: (() => void) | undefined;
    void pdf.getPage(page).then(async sheet => {
      if (!live || !canvas.current) return;
      const size = sheet.getViewport({ scale: 1 });
      const viewport = sheet.getViewport({ scale: Math.min(1200 / size.width, 2000 / size.height) });
      const target = canvas.current;
      target.width = viewport.width;
      target.height = viewport.height;
      const task = sheet.render({ canvas: target, viewport });
      cancel = () => task.cancel();
      await task.promise;
      sheet.cleanup();
    }).catch(() => { if (live) fail(true); });
    return () => { live = false; cancel?.(); };
  }, [pdf, page]);
  if (failed) return <span>{t('Формат не поддерживается')}</span>;
  if (!pdf) return <span>{t('Загрузка…')}</span>;
  return <>
    <Frame className="control-strip">
      <Button square disabled={page === 1} aria-label={t('Назад')} onClick={() => setPage(page - 1)}><Icon name="back" size={16}/></Button>
      <span>{page} / {pdf.numPages}</span>
      <Button square disabled={page === pdf.numPages} aria-label={t('Далее')} onClick={() => setPage(page + 1)}><span style={{ display: 'flex', transform: 'scaleX(-1)' }}><Icon name="back" size={16}/></span></Button>
    </Frame>
    <div className="scroll fill"><canvas ref={canvas} style={{ width: '100%' }}/></div>
  </>;
}
