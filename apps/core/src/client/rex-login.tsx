import { hydrateRoot } from "react-dom/client";
import { DoubanLogin, type DoubanLoginProps } from "@/components/rex/douban-login";

const root = document.getElementById("rex-login");
const initialData = JSON.parse(document.getElementById("__INITIAL_DATA__")?.textContent || "{}") as DoubanLoginProps;
if (root) hydrateRoot(root, <DoubanLogin {...initialData} />);
