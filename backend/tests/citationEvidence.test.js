import { findEvidence, extractCitedSentence, splitSentences, termSet, stripCitationMarks } from '../../frontend/src/utils/citationEvidence.js';
import { formatCitationsFromChunks } from '../src/services/aiService.js';

const CHUNK = '虛擬機器包含完整的客體作業系統，隔離性高但啟動較慢。Docker 容器共用主機核心，映像檔較小，啟動只要幾秒，適合微服務架構。Kubernetes 負責容器的排程、自動擴展與自我修復。';

describe('引用證據比對（精確標亮）', () => {
  test('切句並保留原文位置', () => {
    const s = splitSentences(CHUNK);
    expect(s).toHaveLength(3);
    s.forEach((x) => expect(CHUNK.slice(x.start, x.end)).toBe(x.text));
    expect(splitSentences('Hello world. Second one')).toHaveLength(2);
  });

  test('從 AI 回答段落取出帶有指定來源的那一句', () => {
    const para = '容器共用主機核心，所以啟動比虛擬機器快 [來源 1]。Kubernetes 會自動擴展 [來源 2]。';
    expect(extractCitedSentence(para, 1)).toBe('容器共用主機核心，所以啟動比虛擬機器快。');
    expect(extractCitedSentence(para, 2)).toBe('Kubernetes 會自動擴展。');
    // 同一段落兩次引用同一個來源：依點擊順序取對應的句子
    const twice = 'Docker 共用核心 [來源 1]。K8s 自動擴展 [來源 1]。';
    expect(extractCitedSentence(twice, 1, 0)).toBe('Docker 共用核心。');
    expect(extractCitedSentence(twice, 1, 1)).toBe('K8s 自動擴展。');
    // 標記放在句號後面時，取前一句
    expect(extractCitedSentence('Pod 是最小部署單位。[來源 3]', 3)).toBe('Pod 是最小部署單位。');
    expect(stripCitationMarks('A【來源 1】B［來源2］')).toBe('AB');
  });

  test('找出真正支撐這句話的原文句子', () => {
    const ev = findEvidence('Docker 容器共用主機核心，所以啟動很快', CHUNK);
    expect(ev.quotes[0].text).toBe('Docker 容器共用主機核心，映像檔較小，啟動只要幾秒，適合微服務架構。');
    expect(CHUNK.slice(ev.quotes[0].start, ev.quotes[0].end)).toBe(ev.quotes[0].text);
    expect(ev.score).toBeGreaterThan(0.5);

    const k8s = findEvidence('Kubernetes 會自動擴展容器', CHUNK);
    expect(k8s.quotes.map((q) => q.text)).toContain('Kubernetes 負責容器的排程、自動擴展與自我修復。');
  });

  test('毫無關聯時不亂標', () => {
    expect(findEvidence('今天天氣很好', CHUNK).quotes).toEqual([]);
    expect(findEvidence('', CHUNK).quotes).toEqual([]);
    expect(termSet('the and 的是').size).toBe(0);
  });

  test('後端引用資料包含完整原文段落，前端才能比對', () => {
    const long = 'x'.repeat(3000);
    const [c] = formatCitationsFromChunks([{ id: 'c', document_id: 'd', content: long, original_filename: 'a.pdf', source_location: {} }]);
    expect(c.snippet).toHaveLength(220);
    expect(c.content).toHaveLength(2000);
  });
});
