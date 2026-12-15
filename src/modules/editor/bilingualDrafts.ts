/* ============================================================
 * Curated Chinese drafts for the bilingual writing modal.
 * These are hand-written sample translations for the demo manuscript,
 * NOT machine translation output. A draft only applies when both the
 * section/index key and a text signature match the live paragraph, so
 * editing main.tex gracefully falls back to an empty draft.
 * ============================================================ */

export interface CuratedDraft {
  projectId: string;
  contextKey: string;
  signature: string;
  zh: string;
}

export const CURATED_ZH_DRAFTS: CuratedDraft[] = [
  {
    projectId: 'proj-geoanchor',
    contextKey: 'abstract',
    signature: 'Open-vocabulary remote sensing (RS) segmentation aims',
    zh: '开放词汇遥感（RS）分割旨在根据自由文本描述划分任意土地覆盖类别，这一能力对灾害响应、城市监测与精准农业至关重要。现有的视觉-语言分割模型难以迁移到俯视影像，因为其稠密特征受以物体为中心的先验主导，缺乏显式的地理语义。我们提出 GeoAnchor——一个轻量级框架，通过双向锚点-特征细化模块，将可学习的语义锚点与多尺度 CLIP 特征对齐。语义一致性目标进一步约束类内区域的锚点方向，同时保持类间分离。GeoAnchor 在训练中无需掩码标注，仅在冻结的图像编码器上增加少量参数。在两个遥感基准的零样本协议下，GeoAnchor 相比最强的开放词汇基线将 mIoU 提升 6.8 个点，同时保持有竞争力的推理速度。消融实验表明，锚点对齐与语义一致性带来互补增益。本稿中的所有结果均为模拟演示数据。',
  },
  {
    projectId: 'proj-geoanchor',
    contextKey: 'Introduction|1',
    signature: 'Remote sensing imagery underpins',
    zh: '遥感影像支撑着从洪水制图到作物监测的广泛对地观测任务。传统语义分割模型在封闭标签集上运行，每新增一个类别都需要昂贵的像素级标注。这种封闭世界假设与真实部署日益脱节：分析人员需要用“太阳能板阵列”或“临时避难所”等新颖描述查询俯视影像，而不必重新训练专用模型。',
  },
  {
    projectId: 'proj-geoanchor',
    contextKey: 'Introduction|2',
    signature: 'Open-vocabulary segmentation (OVS) offers',
    zh: '开放词汇分割（OVS）为灵活的对地观测提供了有前景的路径。借助从大规模图文预训练中迁移的视觉-语言知识，近期方法能够分割训练中未见过的类别。然而，大多数 OVS 模型是在以物体为中心的普通照片上开发和评估的。俯视影像在三个方面存在显著差异：目标小而密集，空间上下文跨越数百米，类别语义与光谱及地理线索紧密耦合。',
  },
  {
    projectId: 'proj-geoanchor',
    contextKey: 'Related Work|1',
    signature: 'Open-vocabulary segmentation has progressed along two main lines',
    zh: '开放词汇分割主要沿两条路线发展。两阶段流水线先生成类别无关的掩码候选，再将区域与文本嵌入对齐。GroupViT 引入带文本监督的层次化分组，CAT-Seg 则在图像与文本特征之间聚合代价体。近期，SAM 与 Grounded SAM 展示了可提示分割与开放词汇检测器结合时的强大能力。这些系统功能强大，但计算开销对于大规模俯视影像可能过高。',
  },
  {
    projectId: 'proj-geoanchor',
    contextKey: 'Method|1',
    signature: 'GeoAnchor consists of three components',
    zh: 'GeoAnchor 由三个组件构成：冻结的视觉-语言骨干、语义锚点库，以及轻量的锚点引导掩码解码器。给定图像 $I \\in \\mathbb{R}^{H \\times W \\times 3}$ 和包含 $K$ 个类别名称的词表 $\\{t_k\\}_{k=1}^{K}$，图像编码器生成多尺度 token $F \\in \\mathbb{R}^{N \\times D}$，其中 $N = H\'W\'$。文本编码器将每个类别名称映射为归一化嵌入 $e_k \\in \\mathbb{R}^{D}$。我们的目标是生成掩码 $M \\in [0,1]^{K \\times H\' \\times W\'}$，既保留空间细节，又忠实于语言描述。',
  },
  {
    projectId: 'proj-geoanchor',
    contextKey: 'Experiments|2',
    signature: 'Table~\\ref{tab:main-results} summarizes',
    zh: '表 1 总结了零样本对比结果。采用 ViT-B/16 骨干的 GeoAnchor 达到 48.6 mIoU，分别比 MaskCLIP 和 SCLIP 高出 9.2 和 5.8 个点。扩展到 ViT-L/14 后，mIoU 进一步提升至 52.3，但吞吐量有所下降。相对冻结基线，ViT-B/16 上的参数开销仍然很小（92.4M 对 86.2M），而大模型的开销主要来自骨干本身。我们注意到 OA 的提升小于 mIoU 的提升，这表明增益主要来自更好的边界与稀有类别，而非全局偏置。',
  },
];

export function findCuratedDraft(
  projectId: string,
  paragraph: { contextKey: string; raw: string },
): CuratedDraft | undefined {
  return CURATED_ZH_DRAFTS.find(
    (draft) =>
      draft.projectId === projectId &&
      draft.contextKey === paragraph.contextKey &&
      paragraph.raw.includes(draft.signature),
  );
}
