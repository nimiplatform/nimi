import { exploreCopy } from '../copy.js';

export function worldCopy(locale: 'zh' | 'en') {
  const zh = locale === 'zh';
  return {
    ...exploreCopy(locale),
    noDescription: zh ? "暂无描述" : "No description",
    places: zh ? "世界场景" : "Scenes",
    viewScene: zh ? "查看详情" : "View details",
    openNamedScene: (name: string) => zh ? `查看场景：${name}` : `Open scene ${name}`,
    closeScene: zh ? "关闭场景详情" : "Close scene details",
    previousScene: zh ? "上一个场景" : "Previous scene",
    nextScene: zh ? "下一个场景" : "Next scene",
    scenePeople: zh ? "关联人物" : "People here",
    sceneEntities: zh ? "场景要素" : "Notable elements",
    sceneEvents: zh ? "相关事件" : "Related events",
    sceneResources: zh ? "相关资料" : "Related notes",
    sceneConnectedPlaces: zh ? "连通地点" : "Connected places",
    sceneSettingType: zh ? {"interior":"室内","exterior":"室外","mixed":"半开放"} : {"interior":"Interior","exterior":"Exterior","mixed":"Semi-open"},
    illustrationAlt: (name: string, index: number) => zh ? `${name}的插画 ${index}` : `Illustration ${index} of ${name}`,
    enlarge: zh ? "放大查看" : "Enlarge image",
    enlargeIllustration: (name: string) => zh ? `放大查看${name}` : `Enlarge ${name}`,
    fitImage: zh ? "适应窗口" : "Fit to window",
    zoomIn: zh ? "放大图片" : "Zoom in",
    zoomOut: zh ? "缩小图片" : "Zoom out",
    imageViewport: zh ? "插画，双击可缩放，放大后可滚动查看细节" : "Illustration, double-click to zoom and scroll to explore details",
    sceneImageLoading: zh ? "正在加载图片…" : "Loading image…",
    viewOriginalImage: zh ? "查看原图" : "View original image",
    sceneImageUnavailable: zh ? "这张场景大图未能加载。" : "This image could not be loaded.",
    closeImage: zh ? "关闭大图" : "Close image",
    previousImage: zh ? "上一张插画" : "Previous illustration",
    nextImage: zh ? "下一张插画" : "Next illustration",
    story: zh ? "世界设定" : "World setting",
  };
}
