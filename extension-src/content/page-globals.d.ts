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
    tag?: string;
    /** Far outside the visible part of the page. */
    offscreen?: true;
  }

  /** What a read left out, so that an agent does not take a part of the page for all of it. */
  interface NsmSkipped {
    /** Elements outside the visible part of the page. */
    outside: number;
    /** Elements whose children are below the depth limit. */
    deeper: number;
    /** Addresses of the visible frames. */
    frames: string[];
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
    skipped?: NsmSkipped;
    truncated?: boolean;
    scroll?: number[];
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
    __nsmDrag?: { started: boolean; dropped: boolean; ended: boolean };
    __nsmClosedShadows?: WeakMap<Element, ShadowRoot>;
    /** Missing until the content script has run in this frame. */
    __nsmGetOrAssignRef?: (el: Element) => string | null;
    /** Fields that a person filled for an agent: what is in them is a secret wherever else it shows up. */
    __nsmProtectedFields?: (HTMLInputElement | HTMLTextAreaElement)[];
    __nsmIsSensitive?: (el: Element) => boolean;
    __nsmFrames?: () => string[];
    __nsmElementAt?: (x: number, y: number) => Element | null;
    /** `text` read from `root` without what its sensitive elements hold. */
    __nsmRedactText?: (root: Element, text: string) => string;
    /** `text` without what a person typed into a protected field. */
    __nsmHideProtected?: (text: string) => string;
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
