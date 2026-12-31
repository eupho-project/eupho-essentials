// Synthetic, in-memory data only. This file is never included in the app ZIP.
(() => {
  const mark = document.createElement('small');
  mark.textContent = '示例数据';
  const style = document.createElement('style');
  style.textContent = `
    footer small { position:absolute; left:50%; transform:translateX(-50%); font-size:.79rem;
      letter-spacing:.04em; color:var(--muted); }
    @container (max-width:19.9rem) { footer small { display:none; } }
  `;
  document.head.append(style);
  document.getElementById('refresh').before(mark);
  const processors = [
    ['demo.speech.main', '语音转写', '1.3.0', 'audio', 'speech'],
    ['demo.sound.main', '环境音识别', '0.8.2', 'audio', 'sound_event'],
    ['demo.route.main', '轨迹整理', '2.1.0', 'location', 'track'],
    ['demo.text.main', '文本统计', '1.0.0', 'text_note', 'character_count'],
  ].map(([id, name, version, input, output], i) => ({
    id,
    name,
    version,
    inputs: [{ type: input }],
    outputs: [{ type: output, evidence: 'computed' }],
    granted_inputs: i === 3 ? [] : [{ type: input }],
    input_confirmation_required: i >= 2,
  }));
  const uuid = (n) => '019b0000-0000-7000-8000-' + String(n).padStart(12, '0');
  const base = new Date().setHours(16, 35, 28, 0);
  const tasks = [],
    sources = new Map();
  const cases = [
    [0, 'running'],
    [1, 'queued'],
    [0, 'partial', 18],
    [1, 'succeeded', 6],
    [2, 'succeeded', 1],
    [0, 'failed'],
    [1, 'succeeded', 0],
    [0, 'succeeded', 24],
    [1, 'rejected'],
    [2, 'cancelled'],
    [0, 'succeeded', 9],
    [1, 'succeeded', 2],
    [0, 'failed'],
    [0, 'succeeded', 15],
    [2, 'succeeded', 1],
    [0, 'succeeded', 22],
  ];
  cases.forEach(([idx, status, result_count = null], i) => {
    const p = processors[idx];
    const n = [1, 3, 6].includes(i) ? i - 1 : i;
    const audio = idx !== 2;
    const start = base - Math.floor(n / 8) * 86400000 - (n % 8) * 568000 - 340000;
    const updated = start + 340000 - (i === 1 ? 5000 : i === 3 ? 12000 : i === 6 ? 13000 : 0);
    const raw_data_id = uuid(100 + n);
    sources.set(raw_data_id, {
      id: raw_data_id,
      type: audio ? 'audio' : 'location',
      file_name: audio ? `录音_${100 + n}.m4a` : `定位_${100 + n}.csv`,
      started_at: new Date(start).toISOString(),
      ended_at: new Date(start + 300000).toISOString(),
      media_type: audio ? 'audio/mp4' : 'text/csv',
      file_size_bytes: audio ? 4404019 : 16384,
    });
    const t = {
      id: uuid(i + 1),
      raw_data_id,
      processor: p.id,
      processor_version: p.version,
      status,
      result_count,
      created_at: new Date(updated - (i === 1 ? 0 : i === 2 ? 134000 : 19000)).toISOString(),
      updated_at: new Date(updated).toISOString(),
      attempts: ['queued', 'cancelled'].includes(status) ? 0 : 1,
      failure: status === 'failed' ? 'interrupted' : null,
    };
    if (status === 'partial')
      t.partial = {
        succeeded_units: 8,
        failed_units: 2,
        gaps_truncated: false,
        gaps: [
          { start_ms: 90000, end_ms: 120000, reason: 'window-timeout' },
          { start_ms: 180000, end_ms: 210000, reason: 'window-timeout' },
        ],
      };
    if (status === 'rejected')
      t.rejection = { reason: 'unsupported-format', message: '不支持此音频格式' };
    tasks.push(t);
  });
  const bridge = new EventTarget();
  bridge.ready = () => {};
  bridge.call = async (method, args) => {
    if (method === 'processors') return { items: processors, next_cursor: null };
    if (method === 'source') return sources.get(args.raw_data_id);
    if (method === 'detail') return tasks.find((t) => t.id === args.processing_id);
    if (method !== 'tasks') throw new Error('Unsupported demo method');
    const order = args.sort_by || 'updated_at';
    const rows = tasks
      .filter(
        (t) =>
          (!args.status || args.status.includes(t.status)) &&
          (!args.processor || args.processor === t.processor) &&
          (!args.raw_data_id || t.raw_data_id === args.raw_data_id),
      )
      .sort((a, b) => b[order].localeCompare(a[order]));
    const offset = Number(args.cursor || 0),
      end = offset + 10;
    const items = rows.slice(offset, end).map((t) => {
      if (!t.partial) return t;
      const { gaps, ...partial } = t.partial;
      return { ...t, partial };
    });
    return { items, next_cursor: end < rows.length ? String(end) : null };
  };
  window.eupho = bridge;
})();
