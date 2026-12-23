export function MetricStrip({ items = [] }) {
  const accentStyles = {
    indigo: { bar: 'bg-indigo-600', chip: 'bg-indigo-50 text-indigo-600' },
    emerald: { bar: 'bg-emerald-500', chip: 'bg-emerald-50 text-emerald-600' },
    amber: { bar: 'bg-amber-500', chip: 'bg-amber-50 text-amber-600' },
    red: { bar: 'bg-red-500', chip: 'bg-red-50 text-red-600' },
  };

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {items.map((item) => {
        const Icon = item.icon;
        const a = accentStyles[item.accent] || accentStyles.indigo;
        return (
          <div
            key={item.label}
            className="panel relative overflow-hidden p-5 transition-shadow hover:shadow-md"
          >
            <div className={`absolute inset-x-0 top-0 h-[3px] ${a.bar}`} aria-hidden="true" />
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-500">{item.label}</p>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="font-mono-num text-[30px] font-bold leading-none tracking-tight text-slate-900">
                    {item.value}
                  </span>
                  {item.badge && (
                    <span className={`rounded-full px-2 py-0.5 font-mono-num text-[11px] font-semibold ${a.chip}`}>
                      {item.badge}
                    </span>
                  )}
                </div>
                {item.sub && (
                  <p className="mt-2 text-xs text-slate-500 truncate">{item.sub}</p>
                )}
              </div>
              {Icon && (
                <div className={`shrink-0 rounded-lg p-2.5 ${a.chip}`}>
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
