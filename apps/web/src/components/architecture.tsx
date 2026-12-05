const box = "fill-[var(--color-surface)] stroke-[var(--color-line-strong)]";
function T({ x, y, children, mono, muted }: { x: number; y: number; children: string; mono?: boolean; muted?: boolean }) {
  return (
    <text x={x} y={y} fontSize={mono ? 11 : 13}
      className={`${mono ? "font-mono" : ""} ${muted ? "fill-[var(--color-muted)]" : "fill-[var(--color-fg)]"}`}>{children}</text>
  );
}

/** Architecture: the same proxy breaks the agent in testing and protects it in production. */
export function ArchitectureDiagram() {
  return (
    <figure>
      <div className="overflow-x-auto"><svg viewBox="0 0 900 310" className="h-auto w-full min-w-[620px]" role="img"
        aria-label="Your agent talks to the Claude API and its MCP tools through the Faultline proxy. In testing the proxy injects faults and records traces for the engine, which fuzzes, shrinks and hardens. In production the same proxy runs the hardened policy as a gateway.">
        <defs>
          <marker id="arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0 0L8 4L0 8z" fill="var(--color-muted)" />
          </marker>
        </defs>
        {/* agent */}
        <rect x="10" y="100" width="150" height="70" rx="6" className={box} />
        <T x={24} y={130}>Your agent</T>
        <T x={24} y={150} mono muted>any language</T>
        {/* proxy */}
        <rect x="250" y="20" width="300" height="214" rx="6" className="fill-[var(--color-surface)] stroke-[var(--color-hazard)]" />
        <T x={266} y={46}>Faultline proxy</T>
        <T x={266} y={64} mono muted>test: inject faults, record</T>
        <T x={266} y={80} mono muted>prod: enforce policy (gateway)</T>
        <rect x="266" y="96" width="268" height="36" rx="4" className={box} />
        <T x={278} y={118} mono>model proxy</T>
        <rect x="266" y="140" width="268" height="36" rx="4" className={box} />
        <T x={278} y={162} mono>MCP proxy</T>
        <rect x="266" y="184" width="268" height="36" rx="4" className={box} />
        <T x={278} y={206} mono muted>Crumple Zone policy (both)</T>
        {/* upstreams */}
        <rect x="640" y="70" width="250" height="56" rx="6" className={box} />
        <T x={656} y={94}>Claude API</T>
        <T x={656} y={112} mono muted>replay cache in front</T>
        <rect x="640" y="150" width="250" height="56" rx="6" className={box} />
        <T x={656} y={174}>Tools</T>
        <T x={656} y={192} mono muted>Tool Twins or real MCP servers</T>
        {/* engine */}
        <rect x="250" y="262" width="300" height="40" rx="6" className={box} />
        <T x={266} y={287} mono>engine: suite, fuzz, shrink, harden</T>
        <path d="M160 135H246" stroke="var(--color-muted)" markerEnd="url(#arr)" />
        <path d="M534 114C590 114 590 98 636 98" fill="none" stroke="var(--color-muted)" markerEnd="url(#arr)" />
        <path d="M534 158C590 158 590 178 636 178" fill="none" stroke="var(--color-muted)" markerEnd="url(#arr)" />
        <path d="M400 234V258" stroke="var(--color-muted)" strokeDasharray="3 3" markerEnd="url(#arr)" />
      </svg></div>
      <figcaption className="mt-3 text-sm text-muted">
        Point <span className="font-mono text-fg">ANTHROPIC_BASE_URL</span> and your MCP URLs at the proxy. No agent code changes.
      </figcaption>
    </figure>
  );
}
