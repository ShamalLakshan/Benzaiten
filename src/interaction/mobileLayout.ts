/**
 * Chooses top vs bottom edge docking for the mobile highlight action bar so it
 * stays clear of Android/iOS native text selection bars and drag teardrops.
 */
export function chooseMobileSelectionDock(
  selTop: number,
  selBottom: number,
  wrapHeight: number
): "top" | "bottom" {
  if (wrapHeight <= 0 || selTop < 135) {
    return "bottom";
  }
  const selMid = (selTop + selBottom) / 2;
  const spaceBelow = wrapHeight - selBottom;
  const useTopDock = selMid >= wrapHeight * 0.5 || selTop > spaceBelow + 80;
  return useTopDock ? "top" : "bottom";
}
