import { getLoginSession, safeI18n } from "./auth";
import { type DoubanCollectAction, type DoubanInterestStatus, markDoubanSubject } from "./frodo";

export const COLLECT_ACTION_FUNCTION = "collectDoubanItem";

export interface ParsedDoubanAction {
  action: DoubanCollectAction;
  itemType: "movie" | "tv";
  doubanId: string;
}

const ACTION_ID_RE = /^(mark|doing|done|unmark):(movie|tv):(\d+)$/;

export function parseDoubanActionId(actionId: string): ParsedDoubanAction | null {
  const match = ACTION_ID_RE.exec(String(actionId ?? "").trim());
  if (!match) return null;
  return {
    action: match[1] as DoubanCollectAction,
    itemType: match[2] as "movie" | "tv",
    doubanId: match[3],
  };
}

export function buildDoubanItemActions(
  doubanId: number | string,
  mediaType: "movie" | "tv",
  options?: { loggedIn?: boolean; currentStatus?: DoubanInterestStatus },
): WidgetAction[] | undefined {
  if (!options?.loggedIn) return undefined;
  const idStr = String(doubanId).trim();
  if (!/^\d+$/.test(idStr)) return undefined;

  const currentStatus = options.currentStatus;
  const actions: WidgetAction[] = [];
  const push = (action: DoubanCollectAction, label: string) => {
    actions.push({
      id: `${action}:${mediaType}:${idStr}`,
      title: safeI18n(label),
      functionName: COLLECT_ACTION_FUNCTION,
    });
  };

  if (currentStatus !== "mark") {
    push("mark", "标为想看");
  }
  if (mediaType === "tv" && currentStatus !== "doing") {
    push("doing", "标为在看");
  }
  if (currentStatus !== "done") {
    push("done", "标为看过");
  }
  if (currentStatus) {
    push("unmark", "取消收藏");
  }
  return actions;
}

const SUCCESS_MESSAGES: Record<DoubanCollectAction, string> = {
  mark: "已标记为想看",
  doing: "已标记为在看",
  done: "已标记为看过",
  unmark: "已取消收藏",
};

export async function handleCollectDoubanItem(
  params: Pick<WidgetItemActionParams, "actionId" | "itemId">,
): Promise<WidgetActionResult> {
  const parsed = parseDoubanActionId(params.actionId);
  if (!parsed) {
    return { message: safeI18n("无法识别的收藏操作") };
  }
  const session = await getLoginSession();
  if (!session) {
    return { message: safeI18n("请先在插件设置中登录豆瓣账号") };
  }
  try {
    await markDoubanSubject({
      itemType: parsed.itemType,
      doubanId: parsed.doubanId,
      action: parsed.action,
    });
    return {
      message: safeI18n(SUCCESS_MESSAGES[parsed.action]),
      refresh: true,
    };
  } catch (error) {
    return {
      message: error instanceof Error ? error.message : safeI18n("操作失败，请稍后重试"),
    };
  }
}
