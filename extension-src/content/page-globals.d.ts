/** What content/accessibility-tree.ts puts on `window` in the page's MAIN world. */
export {};

declare global {
  interface NsmFrameworkInfo {
    framework: string;
    componentName: string;
    source: string | null;
    sourceDetail?: { fileName: string; lineNumber: number | null; columnNumber: number | null; formatted: string } | null;
    componentStack?: string[];
    props?: unknown;
    hooksCount?: number;
    mobxStores?: { propName: string; className: string; keys: string[] }[];
  }

  interface NsmFindItem {
    ref: string;
    role: string;
    name: string;
    value: string;
    placeholder: string;
    ariaLabel: string;
    labelText: string;
    title: string;
    alt: string;
    containerText: string;
    idAttr: string;
    testId: string;
  }

  interface NsmTreeOptions {
    findData?: boolean;
    snapshotMap?: boolean;
    shadowRoots?: boolean;
    boxes?: boolean;
  }

  interface NsmTreeResult {
    error?: string;
    pageContent: string;
    viewport: { width: number; height: number };
    url?: string;
    title?: string;
    items?: NsmFindItem[];
    refSignatures?: Record<string, string>;
  }

  interface NsmResolvedRef {
    error?: undefined;
    x: number;
    y: number;
    rect: { x: number; y: number; width: number; height: number };
    tagName: string;
    role: string;
    label: string;
  }

  interface NsmHitTest {
    occluded: boolean;
    point?: [number, number];
    occludedBy?: {
      ref: string | null;
      tagName: string;
      id: string;
      className: string;
      role: string;
      text: string;
      position: string;
      zIndex: string;
    };
  }

  interface Window {
    __nsmBgClickGuard?: boolean;
    __nsmWorkflowRecorderActive?: boolean;
    __nsmWorkflowRecorderSkipSensitive?: boolean;
    __nsmTeardownWorkflowRecorder?: () => void;
    __nsmElementMap: Record<string, WeakRef<Element>>;
    __nsmElementReverseMap: WeakMap<Element, string>;
    __nsmRefCounter: number;
    __nsmClosedShadows?: WeakMap<Element, ShadowRoot>;
    /** Missing until the content script has run in this frame. */
    __nsmGetOrAssignRef?: (el: Element) => string | null;
    __nsmIsSensitive?: (el: Element) => boolean;
    /** `text` read from `root` without what its sensitive elements hold. */
    __nsmRedactText?: (root: Element, text: string) => string;
    __nsmInspectFramework?: (el: Element) => NsmFrameworkInfo | null;
    __nsmCheckHitTest?: (ref: string | null, x: number, y: number) => NsmHitTest;
    __nsmResolveRef: (ref: string, scrollIntoViewIfNeeded?: boolean) => NsmResolvedRef | { error: string };
    __generateAccessibilityTree: (
      filter?: string,
      maxDepth?: number,
      maxChars?: number,
      rootRefId?: string | null,
      options?: NsmTreeOptions
    ) => NsmTreeResult;
  }
}
