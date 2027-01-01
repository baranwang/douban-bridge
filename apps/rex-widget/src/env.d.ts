/// <reference types="@rstest/core/importMeta" />

declare let collectDoubanItem: (
  params: DoubanBridge.GlobalParams & WidgetItemActionParams,
) => WidgetActionResult | undefined | Promise<WidgetActionResult | undefined>;
