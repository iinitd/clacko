import { isWeb } from "../constants/platform";
import type { WebPreviewSnapshot } from "../web-preview/types";
import { FolioView as FolioViewWeb } from "./FolioView.web";
import { FolioView as FolioViewNative } from "./FolioView.native";

export interface FolioViewProps {
  folioId: string;
  snapshot: WebPreviewSnapshot;
}

export function FolioView(props: FolioViewProps) {
  return isWeb ? <FolioViewWeb {...props} /> : <FolioViewNative {...props} />;
}
