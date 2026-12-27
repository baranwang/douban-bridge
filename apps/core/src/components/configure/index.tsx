import { Button } from "@douban-bridge/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@douban-bridge/ui/components/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "@douban-bridge/ui/components/item";
import { Spinner } from "@douban-bridge/ui/components/spinner";
import { Switch } from "@douban-bridge/ui/components/switch";
import { Toaster, toast } from "@douban-bridge/ui/components/toast";
import { ImageProviderSortable } from "@douban-bridge/ui/image-providers";
import { useForm } from "@tanstack/react-form";
import { isEqual } from "es-toolkit";
import { hc } from "hono/client";
import { Copy, Film, Image, Settings, Tv } from "lucide-react";
import { type FC, Fragment, useCallback, useEffect, useMemo, useState } from "react";
import {
  COLLECTION_CONFIGS,
  isYearlyRankingId,
  MOVIE_GENRE_CONFIGS,
  MOVIE_YEARLY_RANKING_ID,
  TV_GENRE_CONFIGS,
  TV_YEARLY_RANKING_ID,
  type YearlyRankingId,
  type YearlyRankingItem,
} from "@/libs/collections";
import type { Config } from "@/libs/config";
import type { PublicUser } from "@/libs/public-user";
import { track } from "@/libs/track";
import { useSchemeLaunch } from "@/libs/use-scheme-launch";
import type { ConfigureRoute } from "@/routes/configure";
import { GenreDrawer } from "../genre-drawer";
import { SettingSection } from "../setting-section";
import { YearlyRankingDrawer } from "../yearly-ranking-drawer";
import { ConfigureContext } from "./context";

export interface ConfigureProps {
  config: Config;
  manifestUrl: string;
  user?: PublicUser;
  yearlyRankings?: Partial<Record<YearlyRankingId, YearlyRankingItem[]>>;
}

const client = hc<ConfigureRoute>("/configure");

export const Configure: FC<ConfigureProps> = ({
  config: initialConfig,
  manifestUrl: initialManifestUrl,
  user,
  yearlyRankings,
}) => {
  const [manifestUrl, setManifestUrl] = useState(initialManifestUrl);
  const [savedConfig, setSavedConfig] = useState(initialConfig);
  const isStarredUser = !!user?.hasStarred;

  const form = useForm({
    defaultValues: initialConfig,
    onSubmit: async ({ value }) => {
      try {
        const res = await client.index.$post({ json: value });
        const result = await res.json();
        if (result.success && result.manifestUrl) {
          setManifestUrl(result.manifestUrl);
          setSavedConfig(value); // 更新已保存的配置
          toast.add({ title: isStarredUser ? "配置已保存" : "配置链接已生成", type: "success" });
          track("保存配置");
        } else {
          toast.add({ title: "保存失败", type: "error" });
        }
      } catch {
        toast.add({ title: "保存失败，请稍后重试", type: "error" });
      }
    },
  });

  // 监听页面离开事件，提示未保存的改动
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      // 对比当前值与最后保存的配置
      const hasChanges = !isEqual(form.state.values, savedConfig);
      if (hasChanges) {
        e.preventDefault();
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [form, savedConfig]);

  const copyToClipboard = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.add({ title: "链接已复制到剪贴板", type: "success" });
      track("复制 Manifest");
    } catch {
      toast.add({ title: "复制失败", type: "error" });
    }
  }, []);

  const handleImport = useSchemeLaunch("未检测到支持的应用，请确保已安装兼容 stremio 协议的应用");

  // 创建类型榜单 ID 集合，用于过滤
  const movieGenreIds = useMemo(() => new Set(MOVIE_GENRE_CONFIGS.map((c) => c.id)), []);
  const tvGenreIds = useMemo(() => new Set(TV_GENRE_CONFIGS.map((c) => c.id)), []);

  const getConfigsByType = useCallback(
    (type: "movie" | "series") => {
      const genreIds = type === "movie" ? movieGenreIds : tvGenreIds;
      // 过滤掉类型榜单和年度榜单，它们会单独渲染为抽屉
      return COLLECTION_CONFIGS.filter((c) => c.type === type && !genreIds.has(c.id) && !isYearlyRankingId(c.id));
    },
    [movieGenreIds, tvGenreIds],
  );

  const movieConfigs = useMemo(() => getConfigsByType("movie"), [getConfigsByType]);
  const seriesConfigs = useMemo(() => getConfigsByType("series"), [getConfigsByType]);

  const manifestUrlConfigs = useMemo(() => {
    const stremioUrl = manifestUrl.replace(/^https?:\/\//, "stremio://");
    const forwardUrl = new URL("forward://stremio");
    forwardUrl.searchParams.set("url", manifestUrl);
    return {
      stremio: stremioUrl,
      forward: forwardUrl.toString(),
    };
  }, [manifestUrl]);

  return (
    <ConfigureContext.Provider value={{ isStarredUser }}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          form.handleSubmit();
        }}
        className="flex h-full flex-col"
      >
        {/* 中间：可滚动的列表 */}
        <div className="relative flex-1 overflow-hidden">
          <div className="h-full space-y-4 overflow-y-auto pb-4">
            <div className="page-container space-y-4 px-4">
              {/* 通用模块 */}
              <SettingSection title="通用" icon={<Settings className="size-4 text-muted-foreground" />}>
                <ItemGroup className="rounded-lg border">
                  {/* 动态集合 */}
                  <form.Field name="dynamicCollections">
                    {(field) => (
                      <Item size="sm">
                        <ItemContent>
                          <ItemTitle>启用动态集合</ItemTitle>
                          <ItemDescription>豆瓣会不定期更新一些集合，启用后会自动添加</ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          <Switch name={field.name} checked={field.state.value} onCheckedChange={field.handleChange} />
                        </ItemActions>
                      </Item>
                    )}
                  </form.Field>
                </ItemGroup>
              </SettingSection>

              {/* 图片提供商模块 */}
              <SettingSection
                title="图片来源"
                icon={<Image className="size-4 text-muted-foreground" />}
                footer="拖动排序调整优先级，排在前面的图片来源将优先使用"
              >
                <ItemGroup>
                  <form.Field name="imageProviders" mode="array">
                    {(field) => (
                      <ImageProviderSortable
                        value={field.state.value}
                        onChange={field.handleChange}
                        disabled={!user?.hasStarred}
                      />
                    )}
                  </form.Field>
                </ItemGroup>
              </SettingSection>

              <form.Field name="catalogIds" mode="array">
                {(field) => {
                  const handleChange = (id: string, checked: boolean) => {
                    field.handleChange((prev) => (checked ? [...prev, id] : prev.filter((i) => i !== id)));
                  };

                  const renderCatalogItems = (items: typeof movieConfigs) =>
                    items.map((item, index, array) => (
                      <Fragment key={item.id}>
                        <Item size="sm" render={<label />}>
                          <ItemContent>
                            <ItemTitle>{item.name}</ItemTitle>
                          </ItemContent>
                          <ItemActions>
                            <Switch
                              checked={field.state.value.includes(item.id)}
                              onCheckedChange={(checked) => handleChange(item.id, checked)}
                            />
                          </ItemActions>
                        </Item>
                        {index !== array.length - 1 && <ItemSeparator />}
                      </Fragment>
                    ));

                  return (
                    <>
                      {/* 电影分类 */}
                      <SettingSection title="电影" icon={<Film className="size-4 text-muted-foreground" />}>
                        <ItemGroup className="rounded-lg border">
                          {renderCatalogItems(movieConfigs)}
                          <ItemSeparator />
                          <GenreDrawer
                            title="电影类型榜"
                            items={MOVIE_GENRE_CONFIGS}
                            catalogIds={field.state.value}
                            onToggle={handleChange}
                          />
                          <ItemSeparator />
                          <YearlyRankingDrawer
                            yearlyRankingId={MOVIE_YEARLY_RANKING_ID}
                            title="豆瓣年度评分最高电影"
                            items={yearlyRankings?.[MOVIE_YEARLY_RANKING_ID]}
                            catalogIds={field.state.value}
                            onToggle={handleChange}
                          />
                        </ItemGroup>
                      </SettingSection>

                      {/* 剧集分类 */}
                      <SettingSection title="剧集" icon={<Tv className="size-4 text-muted-foreground" />}>
                        <ItemGroup className="rounded-lg border">
                          {renderCatalogItems(seriesConfigs)}
                          <ItemSeparator />
                          <GenreDrawer
                            title="剧集类型榜"
                            items={TV_GENRE_CONFIGS}
                            catalogIds={field.state.value}
                            onToggle={handleChange}
                          />
                          <ItemSeparator />
                          <YearlyRankingDrawer
                            yearlyRankingId={TV_YEARLY_RANKING_ID}
                            title="豆瓣年度评分最高剧集"
                            items={yearlyRankings?.[TV_YEARLY_RANKING_ID]}
                            catalogIds={field.state.value}
                            onToggle={handleChange}
                          />
                        </ItemGroup>
                      </SettingSection>
                    </>
                  );
                }}
              </form.Field>
            </div>
          </div>

          {/* 底部渐变遮罩 */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-linear-to-t from-background to-transparent" />
        </div>

        {/* 底部：固定操作区 */}
        <div className="page-container shrink-0 px-4 pt-4">
          <form.Subscribe selector={(state) => [state.values.catalogIds, state.isSubmitting, state.values] as const}>
            {([catalogIds, isSubmitting, values]) => {
              const isNoneSelected = catalogIds.length === 0;
              const hasChanges = !isEqual(values, savedConfig);

              const saveButtonText = isStarredUser ? "保存配置" : "生成配置链接";
              const loadingText = isStarredUser ? "保存中..." : "生成中...";

              return (
                <div className="flex gap-2">
                  <Button
                    type="submit"
                    className="flex-2"
                    size="lg"
                    disabled={isNoneSelected || !hasChanges || isSubmitting}
                  >
                    {isSubmitting ? (
                      <>
                        <Spinner />
                        {loadingText}
                      </>
                    ) : (
                      saveButtonText
                    )}
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger render={<Button variant="outline" size="lg" className="flex-1" />}>
                      安装
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => copyToClipboard(manifestUrl)}>
                        <Copy />
                        复制链接
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        render={<a href={manifestUrlConfigs.stremio} />}
                        onClick={() => handleImport("导入 Stremio")}
                      >
                        <img className="size-4" src="/stremio-logo.png" />
                        导入 Stremio
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        render={<a href={manifestUrlConfigs.forward} />}
                        onClick={() => handleImport("导入 Forward")}
                      >
                        <img className="size-4" src="https://forward.inch.red/favicon.ico" />
                        导入 Forward
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              );
            }}
          </form.Subscribe>
        </div>
      </form>
      <Toaster />
    </ConfigureContext.Provider>
  );
};
