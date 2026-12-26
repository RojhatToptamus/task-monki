/**
 * The revision a Design's canvas shows: its preview generation, and whether it is still the
 * candidate the agent checks or the published one. A cutover or a newly opened candidate
 * switches it; the canvas then loads it afresh.
 */
export interface DesignCanvasRouteIdentity {
  taskId: string;
  generationId: string;
  routeId: string;
  revision: string;
}

/**
 * A Design canvas route as a host answers main: its address and, while the canvas is
 * shown, the id of the network lease main releases with `releaseDesignCanvasRoute`.
 */
export interface DesignCanvasResolvedRoute extends DesignCanvasRouteIdentity {
  url: string;
  origin: string;
  allowedOrigins?: string[];
  networkLease?: { proxyUrl: string; leaseId: string };
}

export interface DesignCanvasBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ShowDesignCanvasRequest extends DesignCanvasRouteIdentity {
  designId: string;
  requestId: number;
  bounds: DesignCanvasBounds;
}

export interface HideDesignCanvasRequest {
  designId: string;
  requestId: number;
}

/** Something of the page lies over the canvas, or no longer does. The page in the canvas goes on either way. */
export interface CoverDesignCanvasRequest {
  designId: string;
  covered: boolean;
}

export interface RefreshDesignCanvasRequest {
  designId: string;
  generationId: string;
  requestId: number;
}

export interface ApproveDesignCanvasExternalRequest {
  designId: string;
  pendingId: string;
}

/**
 * What the canvas asks of the page: to approve a link the Design opened, by the host it
 * names; or that a revision did not load.
 */
export type DesignCanvasEvent =
  | { type: 'external-link-requested'; designId: string; pendingId: string; destinationHost: string }
  | { type: 'load-failed'; designId: string; generationId: string; reason: string };

/**
 * Narrow Electron-only bridge for the isolated native canvas surface.
 * The renderer sends stored identities and bounds. It never sends a URL.
 */
export interface DesignCanvasApi {
  show(input: ShowDesignCanvasRequest): Promise<void>;
  hide(input: HideDesignCanvasRequest): Promise<void>;
  /** What the canvas shows now, as an address of a picture; none while it shows nothing. */
  picture(designId: string): Promise<string | undefined>;
  cover(input: CoverDesignCanvasRequest): Promise<void>;
  refresh(input: RefreshDesignCanvasRequest): Promise<void>;
  approveExternal(input: ApproveDesignCanvasExternalRequest): Promise<boolean>;
  /** The canvas's own events, apart from any host's. */
  onEvent(listener: (event: DesignCanvasEvent) => void): () => void;
}
