export default function AppRouteLoading() {
  return (
    <>
      <div className="topbar">
        <div className="topbar-inner">
          <div className="space-y-2">
            <div className="sk" style={{ width: 160, height: 22 }} />
            <div className="sk" style={{ width: 260, height: 12 }} />
          </div>
          <div className="spacer" />
          <div className="sk" style={{ width: 96, height: 30, borderRadius: 6 }} />
        </div>
      </div>

      <div className="content" aria-busy="true" aria-label="Loading page">
        <div className="kpis">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="kpi">
              <div className="sk" style={{ width: "45%", height: 11 }} />
              <div className="sk mt-2" style={{ width: "60%", height: 24 }} />
              <div className="sk mt-2" style={{ width: "75%", height: 11 }} />
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="card space-y-3 lg:col-span-7">
            <div className="sk" style={{ width: "35%", height: 14 }} />
            <div className="h-[220px] w-full animate-pulse rounded-md bg-[var(--surface-2)]" />
          </div>
          <div className="card space-y-3 lg:col-span-5">
            <div className="sk" style={{ width: "40%", height: 14 }} />
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="sk" style={{ width: `${85 - i * 8}%`, height: 14 }} />
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
