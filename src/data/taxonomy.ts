import type { Locale } from '@/types';

export interface ResearchField {
  id: string;
  zh: string;
  en: string;
  short?: string;
}

export const RESEARCH_FIELDS: ResearchField[] = [
  { id: 'computer-vision', zh: '计算机视觉', en: 'Computer Vision' },
  { id: 'machine-learning', zh: '机器学习', en: 'Machine Learning' },
  { id: 'nlp', zh: '自然语言处理', en: 'Natural Language Processing' },
  { id: 'multimedia', zh: '多媒体', en: 'Multimedia' },
  { id: 'data-mining', zh: '数据挖掘', en: 'Data Mining' },
  { id: 'robotics', zh: '机器人与自动化', en: 'Robotics & Automation' },
  { id: 'remote-sensing', zh: '遥感与地球观测', en: 'Remote Sensing & Earth Observation' },
  { id: 'medical-imaging', zh: '医学影像', en: 'Medical Imaging' },
  { id: 'graphics', zh: '计算机图形学', en: 'Computer Graphics' },
  { id: 'hci', zh: '人机交互', en: 'Human-Computer Interaction' },
  { id: 'signal-processing', zh: '信号处理', en: 'Signal Processing' },
  { id: 'interdisciplinary', zh: '交叉学科', en: 'Interdisciplinary' },
];

const FIELD_MAP = new Map(RESEARCH_FIELDS.map((f) => [f.id, f]));

export function fieldLabel(id: string, locale: Locale): string {
  const item = FIELD_MAP.get(id);
  if (!item) return id;
  return locale === 'zh' ? item.zh : item.en;
}

export function fieldLabelPair(id: string): { zh: string; en: string } {
  const item = FIELD_MAP.get(id);
  return item ? { zh: item.zh, en: item.en } : { zh: id, en: id };
}
