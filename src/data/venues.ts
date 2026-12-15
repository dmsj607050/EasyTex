import type { Venue, VenueDataSnapshot } from '@/types';

/**
 * EasyTex V0.1 — SIMULATED venue catalogue (owned by the Venue module).
 *
 * Every deadline, review-cycle number, quartile, impact factor, acceptance rate
 * and APC below is offline mock data for the prototype. Nothing here is fetched
 * from CCFDDL, the official conference sites or publisher pages. The website
 * URLs point at the real official domains so that users can verify details,
 * but the dates and metrics shown in EasyTex must never be treated as live.
 *
 * `services/venues.ts` exposes this catalogue through a replaceable
 * VenueDataSource interface; a future CCFDDL adapter can replace the mock
 * source without touching the UI.
 */
export const VENUE_SOURCE_LABEL = 'EasyTex Mock Dataset (offline prototype; CCFDDL adapter reserved)';
export const VENUE_LAST_UPDATED = '2026-12-01T10:00:00+08:00';
export const VENUE_MOCK_NOTICE =
  'All venue deadlines, review cycles, quartiles, impact factors and acceptance rates are simulated demo data — not live CCFDDL or official publisher data.';

const MOCK = {
  source: VENUE_SOURCE_LABEL,
  lastUpdated: VENUE_LAST_UPDATED,
  isMock: true,
} as const;

const CONFERENCES: Venue[] = [
  {
    id: 'conf-aaai', kind: 'conference', name: 'AAAI Conference on Artificial Intelligence',
    shortName: 'AAAI', year: 2027, fields: ['machine-learning', 'nlp', 'computer-vision', 'robotics'], ccf: 'A',
    website: 'https://aaai.org/', location: 'Vancouver, Canada (simulated)', timezone: 'AoE (UTC−12, simulated)',
    description: 'Broad AI conference covering machine learning, natural language processing, computer vision, robotics, knowledge representation and planning.',
    descriptionZh: '人工智能领域综合性会议，涵盖机器学习、自然语言处理、计算机视觉、机器人与知识表示、规划等方向。',
    abstractDeadline: '2026-12-11T23:59:00+08:00', submissionDeadline: '2026-12-20T23:59:00+08:00',
    notificationDate: '2027-01-20T23:59:00+08:00', cameraReadyDate: '2027-02-05T23:59:00+08:00', conferenceDate: '2027-02-20',
    tags: ['machine learning', 'natural language processing', 'computer vision', 'knowledge representation', 'planning', 'robotics'],
    ...MOCK,
  },
  {
    id: 'conf-wacv', kind: 'conference', name: 'IEEE/CVF Winter Conference on Applications of Computer Vision',
    shortName: 'WACV', year: 2027, fields: ['computer-vision', 'machine-learning'], ccf: 'C',
    website: 'https://wacv.thecvf.com/', location: 'Waikoloa, USA (simulated)', timezone: 'AoE (UTC−12, simulated)',
    description: 'Application-oriented vision conference covering recognition, detection, low-light vision, video understanding, diffusion models and embodied applications.',
    descriptionZh: '面向应用的计算机视觉会议，涵盖识别、检测、低光照视觉、视频理解、扩散模型与具身应用。',
    abstractDeadline: '2026-12-20T23:59:00+08:00', submissionDeadline: '2026-12-28T23:59:00+08:00',
    notificationDate: '2027-02-10T23:59:00+08:00', cameraReadyDate: '2027-03-01T23:59:00+08:00', conferenceDate: '2027-03-28',
    tags: ['open-vocabulary segmentation', 'remote sensing', 'low-light vision', 'object detection', 'video understanding', 'diffusion models'],
    ...MOCK,
  },
  {
    id: 'conf-icassp', kind: 'conference', name: 'IEEE International Conference on Acoustics, Speech and Signal Processing',
    shortName: 'ICASSP', year: 2027, fields: ['signal-processing', 'machine-learning', 'computer-vision', 'multimedia'], ccf: 'B',
    website: 'https://ieeeicassp.org/', location: 'Toronto, Canada (simulated)', timezone: 'AoE (UTC−12, simulated)',
    description: 'Flagship signal processing conference spanning speech, audio, image restoration, multimodal learning and low-light vision.',
    descriptionZh: '信号处理领域旗舰会议，涵盖语音、音频、图像恢复、多模态学习与低光照视觉。',
    abstractDeadline: '2026-12-18T23:59:00+08:00', submissionDeadline: '2027-01-08T23:59:00+08:00',
    notificationDate: '2027-02-25T23:59:00+08:00', cameraReadyDate: '2027-03-20T23:59:00+08:00', conferenceDate: '2027-05-16',
    tags: ['signal processing', 'speech', 'image restoration', 'multimodal learning', 'low-light vision', 'object detection'],
    ...MOCK,
  },
  {
    id: 'conf-igarss', kind: 'conference', name: 'IEEE International Geoscience and Remote Sensing Symposium',
    shortName: 'IGARSS', year: 2027, fields: ['remote-sensing', 'signal-processing', 'computer-vision', 'interdisciplinary'], ccf: 'N/A',
    website: 'https://igarss.org/', location: 'Athens, Greece (simulated)', timezone: 'EET (UTC+2, simulated)',
    description: 'Geoscience and remote sensing symposium covering sensors, earth observation, SAR, hyperspectral imaging and geospatial AI.',
    descriptionZh: '地球科学与遥感研讨会，涵盖传感器、对地观测、SAR、高光谱成像与地理空间人工智能。',
    abstractDeadline: '2027-01-05T23:59:00+08:00', submissionDeadline: '2027-01-12T23:59:00+08:00',
    notificationDate: '2027-03-10T23:59:00+08:00', cameraReadyDate: '2027-04-15T23:59:00+08:00', conferenceDate: '2027-07-12',
    tags: ['remote sensing', 'earth observation', 'hyperspectral imaging', 'land cover classification', 'image segmentation', 'sar'],
    ...MOCK,
  },
  {
    id: 'conf-cvpr', kind: 'conference', name: 'IEEE/CVF Conference on Computer Vision and Pattern Recognition',
    shortName: 'CVPR', year: 2027, fields: ['computer-vision', 'machine-learning'], ccf: 'A',
    website: 'https://cvpr.thecvf.com/', location: 'Denver, USA (simulated)', timezone: 'AoE (UTC−12, simulated)',
    description: 'Flagship computer vision conference covering recognition, segmentation, generative models, low-light vision, remote sensing and embodied vision.',
    descriptionZh: '计算机视觉领域旗舰会议，涵盖识别、分割、生成模型、低光照视觉、遥感与具身视觉等方向。',
    abstractDeadline: '2027-01-12T23:59:00+08:00', submissionDeadline: '2027-01-18T23:59:00+08:00',
    notificationDate: '2027-03-20T23:59:00+08:00', cameraReadyDate: '2027-04-10T23:59:00+08:00', conferenceDate: '2027-06-20',
    tags: ['open-vocabulary segmentation', 'remote sensing', 'vision-language models', 'semantic segmentation', 'object detection', 'diffusion models', 'low-light vision', '3d vision', 'mesh reconstruction'],
    ...MOCK, favorite: true, reminder: true, reminderDays: 7,
  },
  {
    id: 'conf-iclr', kind: 'conference', name: 'International Conference on Learning Representations',
    shortName: 'ICLR', year: 2027, fields: ['machine-learning', 'computer-vision', 'nlp'], ccf: 'N/A',
    website: 'https://iclr.cc/', location: 'Singapore (simulated)', timezone: 'AoE (UTC−12, simulated)',
    description: 'Representation learning conference covering deep learning, generative models, vision-language learning and reinforcement learning. Not listed in the CCF catalogue; marked N/A in this mock dataset.',
    descriptionZh: '表征学习领域代表性会议，涵盖深度学习、生成模型、视觉语言学习与强化学习；CCF 目录未单列，本模拟数据集标注为 N/A。',
    abstractDeadline: '2027-01-18T23:59:00+08:00', submissionDeadline: '2027-01-25T23:59:00+08:00',
    notificationDate: '2027-03-10T23:59:00+08:00', cameraReadyDate: '2027-04-05T23:59:00+08:00', conferenceDate: '2027-04-24',
    tags: ['representation learning', 'generative models', 'vision-language models', 'reinforcement learning', 'graph neural networks', 'diffusion models'],
    ...MOCK,
  },
  {
    id: 'conf-acmmm', kind: 'conference', name: 'ACM International Conference on Multimedia',
    shortName: 'ACM MM', year: 2027, fields: ['multimedia', 'computer-vision', 'hci', 'nlp'], ccf: 'A',
    website: 'https://acmmm.org/', location: 'Dublin, Ireland (simulated)', timezone: 'IST (UTC+1, simulated)',
    description: 'Premier multimedia conference covering multimodal learning, retrieval, video understanding, generative models, HCI and multimedia systems.',
    descriptionZh: '多媒体领域顶级会议，涵盖多模态学习、检索、视频理解、生成模型、人机交互与多媒体系统。',
    abstractDeadline: '2027-01-29T23:59:00+08:00', submissionDeadline: '2027-02-05T23:59:00+08:00',
    notificationDate: '2027-04-20T23:59:00+08:00', cameraReadyDate: '2027-05-20T23:59:00+08:00', conferenceDate: '2027-10-18',
    tags: ['multimedia retrieval', 'video understanding', 'multimodal learning', 'generative models', 'human-computer interaction', 'vision-language models'],
    ...MOCK,
  },
  {
    id: 'conf-siggraph', kind: 'conference', name: 'ACM SIGGRAPH Annual Conference on Computer Graphics and Interactive Techniques',
    shortName: 'SIGGRAPH', year: 2027, fields: ['graphics', 'computer-vision', 'hci'], ccf: 'A',
    website: 'https://siggraph.org/', location: 'Vancouver, Canada (simulated)', timezone: 'PDT (UTC−7, simulated)',
    description: 'Flagship graphics conference covering rendering, geometry processing, sketch-based modeling, mesh reconstruction, neural rendering and interactive techniques.',
    descriptionZh: '计算机图形学旗舰会议，涵盖渲染、几何处理、草图建模、网格重建、神经渲染与交互技术。',
    abstractDeadline: '2027-02-03T23:59:00+08:00', submissionDeadline: '2027-02-10T23:59:00+08:00',
    notificationDate: '2027-04-25T23:59:00+08:00', cameraReadyDate: '2027-05-25T23:59:00+08:00', conferenceDate: '2027-08-10',
    tags: ['mesh reconstruction', 'sketch-based modeling', '3d vision', 'neural rendering', 'geometry processing', 'generative models'],
    ...MOCK,
  },
  {
    id: 'conf-iccv', kind: 'conference', name: 'IEEE/CVF International Conference on Computer Vision',
    shortName: 'ICCV', year: 2027, fields: ['computer-vision', 'machine-learning'], ccf: 'A',
    website: 'https://iccv.thecvf.com/', location: 'Honolulu, USA (simulated)', timezone: 'AoE (UTC−12, simulated)',
    description: 'Premier biennial computer vision conference covering recognition, segmentation, 3D vision, generative models, low-light vision and remote sensing.',
    descriptionZh: '两年一届的计算机视觉顶级会议，涵盖识别、分割、三维视觉、生成模型、低光照视觉与遥感。',
    abstractDeadline: '2027-02-25T23:59:00+08:00', submissionDeadline: '2027-03-02T23:59:00+08:00',
    notificationDate: '2027-06-15T23:59:00+08:00', cameraReadyDate: '2027-07-10T23:59:00+08:00', conferenceDate: '2027-10-18',
    tags: ['open-vocabulary segmentation', 'remote sensing', 'vision-language models', 'semantic segmentation', 'diffusion models', 'low-light vision', '3d vision', 'object detection'],
    ...MOCK,
  },
  {
    id: 'conf-icml', kind: 'conference', name: 'International Conference on Machine Learning',
    shortName: 'ICML', year: 2027, fields: ['machine-learning', 'computer-vision', 'data-mining'], ccf: 'A',
    website: 'https://icml.cc/', location: 'Vienna, Austria (simulated)', timezone: 'CEST (UTC+2, simulated)',
    description: 'Leading machine learning conference spanning learning theory, optimization, generative models, representation learning and applications.',
    descriptionZh: '机器学习领域顶级会议，涵盖学习理论、优化、生成模型、表征学习与应用。',
    abstractDeadline: '2027-04-09T23:59:00+08:00', submissionDeadline: '2027-04-16T23:59:00+08:00',
    notificationDate: '2027-06-20T23:59:00+08:00', cameraReadyDate: '2027-07-15T23:59:00+08:00', conferenceDate: '2027-07-18',
    tags: ['machine learning', 'optimization', 'generative models', 'representation learning', 'graph learning', 'diffusion models'],
    ...MOCK,
  },
  {
    id: 'conf-miccai', kind: 'conference', name: 'International Conference on Medical Image Computing and Computer-Assisted Intervention',
    shortName: 'MICCAI', year: 2027, fields: ['medical-imaging', 'computer-vision', 'machine-learning'], ccf: 'B',
    website: 'https://miccai.org/', location: 'Strasbourg, France (simulated)', timezone: 'CEST (UTC+2, simulated)',
    description: 'Leading medical imaging conference covering segmentation, reconstruction, diagnosis, vision-language models and clinical translation.',
    descriptionZh: '医学影像领域权威会议，涵盖分割、重建、诊断、视觉语言模型与临床转化。',
    abstractDeadline: '2027-04-30T23:59:00+08:00', submissionDeadline: '2027-05-07T23:59:00+08:00',
    notificationDate: '2027-07-10T23:59:00+08:00', cameraReadyDate: '2027-08-05T23:59:00+08:00', conferenceDate: '2027-09-20',
    tags: ['medical image segmentation', 'medical imaging', 'image reconstruction', 'vision-language models', 'clinical translation', 'diffusion models'],
    ...MOCK,
  },
  {
    id: 'conf-neurips', kind: 'conference', name: 'Conference on Neural Information Processing Systems',
    shortName: 'NeurIPS', year: 2027, fields: ['machine-learning', 'computer-vision', 'nlp', 'interdisciplinary'], ccf: 'A',
    website: 'https://neurips.cc/', location: 'Vancouver, Canada (simulated)', timezone: 'AoE (UTC−12, simulated)',
    description: 'Leading machine learning conference spanning foundations, vision, language, scientific computing and interdisciplinary applications.',
    descriptionZh: '机器学习领域顶级会议，涵盖基础理论、视觉、语言、科学计算与交叉学科应用。',
    abstractDeadline: '2027-05-14T23:59:00+08:00', submissionDeadline: '2027-05-21T23:59:00+08:00',
    notificationDate: '2027-09-20T23:59:00+08:00', cameraReadyDate: '2027-10-20T23:59:00+08:00', conferenceDate: '2027-12-06',
    tags: ['machine learning', 'deep learning', 'diffusion models', 'vision-language models', 'scientific computing', 'representation learning'],
    ...MOCK,
  },
  {
    id: 'conf-bmvc', kind: 'conference', name: 'British Machine Vision Conference',
    shortName: 'BMVC', year: 2027, fields: ['computer-vision', 'machine-learning'], ccf: 'C',
    website: 'https://bmvc.org/', location: 'Manchester, UK (simulated)', timezone: 'BST (UTC+1, simulated)',
    description: 'Established British machine vision conference covering core vision, low-level vision, generative models and applications.',
    descriptionZh: '英国机器视觉会议，涵盖核心视觉、底层视觉、生成模型与应用。',
    abstractDeadline: '2027-05-25T23:59:00+08:00', submissionDeadline: '2027-06-01T23:59:00+08:00',
    notificationDate: '2027-07-25T23:59:00+08:00', cameraReadyDate: '2027-08-20T23:59:00+08:00', conferenceDate: '2027-09-08',
    tags: ['computer vision', 'low-light vision', 'object detection', 'image segmentation', 'diffusion models', '3d vision'],
    ...MOCK,
  },
];

const JOURNALS: Venue[] = [
  {
    id: 'jour-tpami', kind: 'journal', name: 'IEEE Transactions on Pattern Analysis and Machine Intelligence',
    shortName: 'TPAMI', fields: ['computer-vision', 'machine-learning'], ccf: 'A',
    website: 'https://www.computer.org/csdl/journal/tp',
    description: 'Top-tier archival journal in pattern analysis and machine intelligence, covering vision, learning, segmentation, multimodal reasoning and efficient inference.',
    descriptionZh: '模式分析与机器智能领域的顶级期刊，涵盖视觉、学习、分割、多模态推理与高效推理。',
    publisher: 'IEEE', quartile: 'SCI Q1', casZone: '中科院 1 区 Top (模拟)', impactFactor: 20.8,
    firstDecisionDays: 45, reviewCycleWeeks: 26, acceptanceRate: 12, openAccess: 'optional', apc: 'US$3,200 (mock)', issn: '0162-8828',
    tags: ['open-vocabulary segmentation', 'vision-language models', 'remote sensing', '3d vision', 'efficient inference', 'machine learning'],
    ...MOCK,
  },
  {
    id: 'jour-ijcv', kind: 'journal', name: 'International Journal of Computer Vision',
    shortName: 'IJCV', fields: ['computer-vision', 'machine-learning'], ccf: 'A',
    website: 'https://link.springer.com/journal/11263',
    description: 'Archival computer vision journal covering theory, geometry, recognition, generative models, 3D vision and multimodal vision.',
    descriptionZh: '计算机视觉领域老牌期刊，涵盖视觉理论、几何、识别、生成模型、三维视觉与多模态视觉。',
    publisher: 'Springer', quartile: 'SCI Q1', casZone: '中科院 1 区 (模拟)', impactFactor: 9.6,
    firstDecisionDays: 60, reviewCycleWeeks: 24, acceptanceRate: 15, openAccess: 'hybrid', apc: 'US$3,290 (mock)', issn: '0920-5691',
    tags: ['3d vision', 'mesh reconstruction', 'vision-language models', 'diffusion models', 'open-vocabulary segmentation', 'image segmentation'],
    ...MOCK,
  },
  {
    id: 'jour-tgrs', kind: 'journal', name: 'IEEE Transactions on Geoscience and Remote Sensing',
    shortName: 'TGRS', fields: ['remote-sensing', 'computer-vision', 'signal-processing'], ccf: 'B',
    website: 'https://www.grss-ieee.org/publications/tgrs/',
    description: 'Leading journal for remote sensing science, sensors, SAR, image segmentation and geospatial analysis.',
    descriptionZh: '遥感科学、传感器、SAR、图像分割与地理空间分析领域的权威期刊。',
    publisher: 'IEEE', quartile: 'SCI Q1', casZone: '中科院 1 区 (模拟)', impactFactor: 7.5,
    firstDecisionDays: 38, reviewCycleWeeks: 18, acceptanceRate: 24, openAccess: 'hybrid', apc: 'US$2,650 (mock)', issn: '0196-2892',
    tags: ['remote sensing', 'image segmentation', 'earth observation', 'hyperspectral imaging', 'land cover classification', 'sar'],
    ...MOCK,
  },
  {
    id: 'jour-isprs', kind: 'journal', name: 'ISPRS Journal of Photogrammetry and Remote Sensing',
    shortName: 'ISPRS JPRS', fields: ['remote-sensing', 'computer-vision'], ccf: 'B',
    website: 'https://www.sciencedirect.com/journal/isprs-journal-of-photogrammetry-and-remote-sensing',
    description: 'ISPRS flagship journal covering photogrammetry, earth observation, semantic segmentation, image fusion and geospatial AI.',
    descriptionZh: 'ISPRS 旗舰期刊，涵盖摄影测量、对地观测、语义分割、图像融合与地理空间人工智能。',
    publisher: 'Elsevier', quartile: 'SCI Q1', casZone: '中科院 1 区 Top (模拟)', impactFactor: 11.2,
    firstDecisionDays: 42, reviewCycleWeeks: 16, acceptanceRate: 18, openAccess: 'hybrid', apc: 'US$3,600 (mock)', issn: '0924-2716',
    tags: ['remote sensing', 'semantic segmentation', 'earth observation', 'photogrammetry', 'image fusion', 'open-vocabulary segmentation'],
    ...MOCK,
  },
  {
    id: 'jour-rs', kind: 'journal', name: 'Remote Sensing',
    shortName: 'Remote Sensing', fields: ['remote-sensing', 'computer-vision', 'signal-processing'], ccf: 'N/A',
    website: 'https://www.mdpi.com/journal/remotesensing',
    description: 'Open-access MDPI journal covering remote sensing methods, sensors, earth observation and geospatial applications. Not ranked in the CCF catalogue.',
    descriptionZh: 'MDPI 开放获取期刊，涵盖遥感方法、传感器、对地观测与地理空间应用；CCF 目录未收录。',
    publisher: 'MDPI', quartile: 'JCR Q1', casZone: '中科院 2 区 (模拟)', impactFactor: 4.2,
    firstDecisionDays: 22, reviewCycleWeeks: 8, acceptanceRate: 38, openAccess: 'full', apc: 'CHF 2,600 (mock)', issn: '2072-4292',
    tags: ['remote sensing', 'image segmentation', 'earth observation', 'land cover classification', 'object detection', 'hyperspectral imaging'],
    ...MOCK,
  },
  {
    id: 'jour-pr', kind: 'journal', name: 'Pattern Recognition',
    shortName: 'Pattern Recognition', fields: ['computer-vision', 'machine-learning', 'signal-processing'], ccf: 'B',
    website: 'https://www.sciencedirect.com/journal/pattern-recognition',
    description: 'Established journal covering pattern recognition, image analysis, statistical learning, 3D vision and multimodal perception.',
    descriptionZh: '模式识别领域老牌期刊，涵盖模式识别、图像分析、统计学习、三维视觉与多模态感知。',
    publisher: 'Elsevier', quartile: 'SCI Q1', casZone: '中科院 1 区 Top (模拟)', impactFactor: 7.5,
    firstDecisionDays: 50, reviewCycleWeeks: 20, acceptanceRate: 18, openAccess: 'hybrid', apc: 'US$3,500 (mock)', issn: '0031-3203',
    tags: ['pattern recognition', 'image segmentation', 'object detection', 'graph learning', '3d vision', 'vision-language models'],
    ...MOCK,
  },
  {
    id: 'jour-media', kind: 'journal', name: 'Medical Image Analysis',
    shortName: 'Medical Image Analysis', fields: ['medical-imaging', 'computer-vision', 'machine-learning'], ccf: 'B',
    website: 'https://www.sciencedirect.com/journal/medical-image-analysis',
    description: 'Leading journal for medical image computing, reconstruction, segmentation, vision-language models and clinical translation.',
    descriptionZh: '医学影像计算领域权威期刊，涵盖重建、分割、视觉语言模型与临床转化。',
    publisher: 'Elsevier', quartile: 'SCI Q1', casZone: '中科院 1 区 Top (模拟)', impactFactor: 10.9,
    firstDecisionDays: 48, reviewCycleWeeks: 18, acceptanceRate: 16, openAccess: 'hybrid', apc: 'US$3,750 (mock)', issn: '1361-8415',
    tags: ['medical imaging', 'medical image segmentation', 'image reconstruction', 'diffusion models', 'vision-language models', 'clinical translation'],
    ...MOCK,
  },
  {
    id: 'jour-tmi', kind: 'journal', name: 'IEEE Transactions on Medical Imaging',
    shortName: 'IEEE TMI', fields: ['medical-imaging', 'computer-vision', 'signal-processing'], ccf: 'B',
    website: 'https://www.embs.org/tmi/',
    description: 'IEEE journal covering medical imaging acquisition, reconstruction, analysis and machine learning for clinical imaging.',
    descriptionZh: 'IEEE 医学影像期刊，涵盖医学成像采集、重建、分析与临床影像机器学习。',
    publisher: 'IEEE', quartile: 'SCI Q1', casZone: '中科院 1 区 Top (模拟)', impactFactor: 8.9,
    firstDecisionDays: 40, reviewCycleWeeks: 16, acceptanceRate: 20, openAccess: 'hybrid', apc: 'US$3,150 (mock)', issn: '0278-0062',
    tags: ['medical imaging', 'image reconstruction', 'medical image segmentation', 'low-light vision', 'diffusion models', 'signal processing'],
    ...MOCK,
  },
];

/** 13 simulated conferences + 8 simulated journals = 21 catalogue entries. */
export const seedVenues: Venue[] = [...CONFERENCES, ...JOURNALS];

export const VENUE_CATALOG_META = {
  version: '0.1.0-mock',
  isMock: true,
  source: VENUE_SOURCE_LABEL,
  lastUpdated: VENUE_LAST_UPDATED,
  conferenceCount: CONFERENCES.length,
  journalCount: JOURNALS.length,
  notice: VENUE_MOCK_NOTICE,
} as const;

export const seedVenueSnapshot: VenueDataSnapshot = {
  venues: seedVenues,
  source: VENUE_SOURCE_LABEL,
  fetchedAt: VENUE_LAST_UPDATED,
  isMock: true,
};

export default seedVenues;
