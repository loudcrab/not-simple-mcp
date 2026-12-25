/** What content/accessibility-tree.ts puts on `window` in the isolated world, where only scripts of the extension see it. */
export {};

declare global {
  interface NsmFrameworkInfo {
    framework: string;
    componentName: string;
    source: string | null;
    sourceDetail?: { fileName: string; lineNumber: number | null; columnNumber: number | null; formatted: string } | null;
    /** Why the source has no line, or is not known. */
    sourceNote?: string;
    componentStack?: string[];
    props?: unknown;
    hooksCount?: number;
    mobxStores?: { propName: string; className: string; keys: string[] }[];
  }

  /** What framework data must not show around one element. It stays inside the extension and the page. */
  interface PageSecret {
    /** The element is a field with a hidden value: nothing of its props is shown. */
    isField: boolean;
    /** Values the page masks and what a person typed for an agent. */
    texts: string[];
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
    /** What the page shows around it: the text of its row, list item or section. */
    containerText: string;
    /** The same text as it stands in the markup, when that differs: blocks without a space between them, and what is not drawn. */
    containerMarkup?: string;
    idAttr: string;
    testId: string;
    tag?: string;
    /** Far outside the visible part of the page. */
    offscreen?: true;
    /** Refs of the outer elements around it under the same name. */
    within?: string[];
    /** Ref of the visible drawing that stands over or under this transparent field. */
    drawnBy?: string;
    /** Has an inline onclick handler or non-negative tabindex. */
    clickable?: true;
    /** Nobody can press it as the page stands now, for certain. */
    outOfReach?: true;
    /** The parts of the page around it: "footer > form". */
    place?: string;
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
    changedTo?: string;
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
    __nsmTeardownWorkflowRecorder?: () => void;
    __nsmElementMap: Record<string, WeakRef<Element>>;
    __nsmElementReverseMap: WeakMap<Element, string>;
    __nsmRefCounter: number;
    __nsmDrag?: { started: boolean; dropped: boolean; ended: boolean };
    /** Puts the attribute `mark` on an element and on the shadow hosts around it, see `withMark`. */
    __nsmMark?: (el: Element, mark: string) => void;
    __nsmMarks?: Map<string, Element[]>;
    /** The element that holds the panels of the extension. Known by itself: a page can give the same id. */
    __nsmPanels?: Element;
    /** Moves the Stop pill away right before a real click (`forClick=true`), so the click reaches the page. */
    __nsmClearStopPill?: (x: number, y: number, forClick?: boolean) => void;
    /** Brings the Stop pill back to the user's chosen edge right after a real click. */
    __nsmRestoreStopPill?: () => void;
    /** True when the Stop pill alone (not another panel of the extension) sits at `(x, y)`. */
    __nsmIsStopPillAt?: (x: number, y: number) => boolean;
    /** Missing until the content script has run in this frame. */
    __nsmGetOrAssignRef?: (el: Element) => string | null;
    /** Fields that a person filled for an agent: what is in them is a secret wherever else it shows up. */
    __nsmProtectedFields?: (HTMLInputElement | HTMLTextAreaElement)[];
    /** See shared/focus.ts. */
    __nsmFocused?: () => { el: Element | null; isHidden: boolean };
    /** Fields that were of the type password when a script of the extension looked at them, with what the page called them then. */
    __nsmPasswordFields?: WeakMap<Element, string>;
    __nsmIsSensitive?: (el: Element) => boolean;
    /** What a person calls this field, never what is in it. */
    __nsmFieldName?: (el: Element) => string;
    __nsmFrames?: () => string[];
    /** The shadow roots an agent may read, see `pageShadowRootOf`, each before those inside it. */
    __nsmShadowRoots: () => ShadowRoot[];
    /** What is written in an element: its innerText, and after it the text in the shadow roots inside, each with the element it was read from. Secrets are in it. */
    __nsmTexts: (el: HTMLElement) => [Element, string][];
    /** The same as one text, without secrets. */
    __nsmTextOf: (el: HTMLElement, texts?: [Element, string][]) => string;
    /** The children of an element as they are drawn: those of its shadow root, and what was put into a slot. */
    __nsmDrawnNodes: (el: Element) => Node[];
    /** The part of the page to read when nobody has named one: its only article, or `main`, or all of it. */
    __nsmMainPart: () => HTMLElement;
    __nsmElementAt?: (x: number, y: number) => Element | null;
    /** `text` read from `root` without what its sensitive elements hold. */
    __nsmRedactText?: (root: Element, text: string) => string;
    /** `text` without what a person typed into a protected field. */
    __nsmHideProtected?: (text: string) => string;
    /** See content/cover-secrets.ts. */
    __nsmCoverSecrets?: (ms: number) => Promise<number>;
    __nsmUncoverSecrets?: () => number;
    /** What `inspectFramework` has to hide around this element. */
    __nsmSecretFor?: (el: Element) => PageSecret;
    /** Normalized accessible name of an element as smart_act sees it. */
    __nsmElementName?: (el: Element) => string;
    /** `isStrict`: only the element, a part of it or its label counts as the element, and null says that it is gone. */
    __nsmCheckHitTest?: (ref: string | null, x: number, y: number, isStrict?: boolean, expectedName?: string | null) => NsmHitTest | null;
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
