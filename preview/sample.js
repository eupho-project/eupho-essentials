// Only bundled by preview/build.py. No implicit fallback in the WebView entry.
(() => {
  const samples = [
    [0, '14:32', 3, 'speech', '沿着河堤再往前走一小段，有一条岔路通到旧书店。下次早点来，带上相机，下午的光正好落在那排窗户上。'],
    [0, '14:07', 0, 'base', '记录了一份运动数据。'],
    [0, '13:46', 0, 'location', '滨江公园 · 南岸步道'],
    [0, '13:12', 0, 'ai_message', '## 河岸散步路线\n\n从**南岸步道**出发，顺光走到旧书店。\n\n| 停留点 | 适合拍摄 |\n| --- | --- |\n| 石桥 | 水面倒影 |\n| 旧书店 | 窗边光影 |\n\n1. 先在桥边等一辆电车。\n2. 用 `1/500 s` 定格车窗的反光。\n\n> 日落前半小时，记得回头看。', 'assistant'],
    [0, '13:11', 0, 'ai_message', '帮我规划一条沿河散步的路线，想拍**倒影**和**街景**。', 'user'],
    [0, '12:35', 0, 'ai_message', String.raw`## 为什么圆的面积是 $\pi r^2$？

把半径为 \(r\) 的圆想象成许多**同心圆环**。距圆心 $x$ 的细环，周长为 $2\pi x$，厚度为 $\mathrm{d}x$。

把这些细环的面积从圆心累加到边缘：

\[
A = \int_0^r 2\pi x\,\mathrm{d}x = \pi r^2
\]

例如，当半径为 $3$ 厘米时：

$$A = \pi \times 3^2 = 9\pi \approx 28.27\;\mathrm{cm}^2$$`, 'assistant'],
    [0, '12:15', 0, 'note', '今天在街角的小店吃到了很喜欢的番茄面。老板说，汤底要用两种番茄，一种味道酸一点，一种熟透了，炖出来才有甜味。\n回家可以试试：先把熟透的番茄切小块，用油炒到起沙，再放另一种番茄，加一点盐和热水。等汤浓了，最后打一个鸡蛋，放一把青菜。\n下次去菜场记得买一小把香葱。'],
    [0, '09:08', 8, 'ambient', '窗外有断断续续的鸟鸣，远处传来电车经过的声音。'],
    [0, '08:20', 1, 'speech', '周六上午去图书馆还书，顺便把上次没看完的那本植物图鉴借回来。'],
    [1, '20:17', 0, 'note', '整理照片的时候发现，同一棵树已经拍了四季。可以选出四张，洗成一套明信片。'],
    [1, '17:40', 0, 'location', '梧桐路 · 花市'],
    [1, '16:10', 0, 'base', '记录了一份位置数据。'],
    [1, '15:30', 4, 'ambient', '雨声渐渐变小，附近有人在收伞。'],
    [1, '10:06', 2, 'speech', '先把阳台左边的位置空出来，给新买的薄荷换个大盆。'],
    [2, '18:07', 0, 'note', '日落比想象中快。刚把画架支好，远山已经从紫色变成了蓝色。'],
    [2, '16:22', 0, 'location', '山顶观景台'],
    [3, '09:10', 3, 'speech', '这条线路坐到终点站，出站后往北走十分钟就是登山口。']
  ];
  const items = samples.map(([offset, time, duration, type, content, role], index) => {
    const start = new Date();
    start.setDate(start.getDate()-offset);
    const [h,m] = time.split(':').map(Number);
    start.setHours(h,m,0,0);
    const item = {id:`demo-${index}`, type, content, started_at:start.toISOString(),
      ended_at:duration ? new Date(+start + duration*60000).toISOString() : null};
    if (role) {
      const prefix = `${role === 'assistant' ? '助手' : '用户'}（1/1）：`;
      item.message = {role,prefix};
      item.content = prefix + content;
    }
    return item;
  });
  window.eupho = Object.assign(new EventTarget(), {
    ready() {},
    async call(method, {start,end,cursor,types,pivot,side}) {
      if (method === 'record_types') {
        const names = [...new Set(items.map(r => r.type))].sort();
        return {items:names, next_cursor:null};
      }
      const range = items.filter(r => !start || (r.started_at >= start && r.started_at < end));
      let rows = range.filter(r => types ? types.includes(r.type) : r.type !== 'base');
      if (method === 'histogram') {
        const first = Date.parse(start);
        const counts = Array(Math.ceil((Date.parse(end)-first)/60000)).fill(0);
        for (const item of rows) counts[Math.floor((Date.parse(item.started_at)-first)/60000)]++;
        return {counts,total:rows.length};
      }
      if (method !== 'browse') throw new Error('Unsupported preview method');
      if (side === 'before') rows = rows.filter(r => r.started_at < pivot);
      if (side === 'after') rows = rows.filter(r => r.started_at >= pivot).reverse();
      const from = Number(cursor ?? 0), to = from + 100;
      const skipped = !pivot && !types && !rows.length ? range.length : 0;
      return {items:rows.slice(from,to), skipped, next_cursor:to < rows.length ? String(to) : null};
    }
  });
})();
