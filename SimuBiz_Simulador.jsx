import { useState, useMemo, useCallback, useEffect } from "react";
import { BarChart, Bar, LineChart, Line, AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend, PieChart, Pie, Cell, ComposedChart } from "recharts";

// ══════════════════════════════════════════════════════════════
// FINANCIAL ENGINE
// ══════════════════════════════════════════════════════════════
const MONTHS_LABELS = ["Ene","Feb","Mar","Abr","May","Jun","Jul","Ago","Sep","Oct","Nov","Dic"];
const SOCIAL_CHARGES = { jubilacion: 0.1017, pami: 0.015, asignaciones: 0.0444, fne: 0.0089, obraSocial: 0.06, art: 0.035 };
const TOTAL_CHARGES = Object.values(SOCIAL_CHARGES).reduce((a,b)=>a+b,0);
const SAC_PROVISION = 1/12;

function runSimulation(config) {
  const { months, inflation, exchangeRate, capex, employees, opex, products, salesConfig, taxes } = config;
  const N = months;
  
  // Inflation accumulated
  const cai = new Array(N);
  cai[0] = 1;
  for (let i = 1; i < N; i++) cai[i] = cai[i-1] * (1 + (inflation[i] || inflation[0]) / 100);
  
  // Exchange rate curve
  const tc = new Array(N);
  tc[0] = exchangeRate[0] || 1200;
  for (let i = 1; i < N; i++) tc[i] = exchangeRate[i] || tc[i-1] * (1 + (inflation[i] || inflation[0]) / 100 * 0.9);
  
  // CAPEX amortization
  const amortMonthly = new Array(N).fill(0);
  let totalCapex = 0;
  capex.forEach(item => {
    const val = item.currency === "USD" ? item.amount * tc[item.month || 0] : item.amount;
    totalCapex += val;
    const monthly = val / (item.lifeYears * 12);
    for (let i = (item.month || 0); i < Math.min(N, (item.month || 0) + item.lifeYears * 12); i++) {
      amortMonthly[i] += monthly;
    }
  });
  
  // Payroll
  const payrollMonthly = new Array(N).fill(0);
  employees.forEach(emp => {
    for (let i = (emp.startMonth || 0); i < N; i++) {
      const adjSalary = emp.salary * cai[i];
      const cost = adjSalary * (1 + TOTAL_CHARGES + SAC_PROVISION) * emp.count;
      payrollMonthly[i] += cost;
    }
  });
  
  // OPEX
  const opexMonthly = new Array(N).fill(0);
  opex.forEach(item => {
    for (let i = 0; i < N; i++) {
      if (item.currency === "USD") opexMonthly[i] += item.amount * tc[i];
      else if (item.adjustByInflation) opexMonthly[i] += item.amount * cai[i];
      else opexMonthly[i] += item.amount;
    }
  });
  
  // Revenue
  const revenueMonthly = new Array(N).fill(0);
  const cmvMonthly = new Array(N).fill(0);
  const unitsSold = new Array(N).fill(0);
  
  products.forEach(prod => {
    for (let i = 0; i < N; i++) {
      const costAdj = prod.costCurrency === "USD" ? prod.cost * tc[i] : prod.cost * cai[i];
      const priceNoTax = costAdj / (1 - (prod.margin/100) - (taxes.iibb/100) - (taxes.cheque/100));
      const priceWithTax = priceNoTax * (1 + taxes.iva/100);
      
      const seasonality = salesConfig.seasonality ? salesConfig.seasonality[i % 12] || 1 : 1;
      let units = prod.baseUnits;
      if (salesConfig.growth === "linear") units = prod.baseUnits + (salesConfig.growthRate || 0) * i;
      else if (salesConfig.growth === "exponential") units = prod.baseUnits * Math.pow(1 + (salesConfig.growthRate || 0) / 100, i);
      units = Math.round(units * seasonality);
      
      unitsSold[i] += units;
      revenueMonthly[i] += units * priceWithTax;
      cmvMonthly[i] += units * costAdj;
    }
  });
  
  // P&L
  const pnl = [];
  const cashFlow = [];
  let cumCash = -totalCapex;
  
  for (let i = 0; i < N; i++) {
    const revenueGross = revenueMonthly[i];
    const ivaDebito = revenueGross * taxes.iva / (100 + taxes.iva);
    const revenueNet = revenueGross - ivaDebito;
    const cmv = cmvMonthly[i];
    const grossProfit = revenueNet - cmv;
    const totalOpex = payrollMonthly[i] + opexMonthly[i];
    const ebitda = grossProfit - totalOpex + amortMonthly[i];
    const ebit = grossProfit - totalOpex;
    const iibb = revenueNet * taxes.iibb / 100;
    const impCheque = (revenueGross + totalOpex) * taxes.cheque / 100;
    const preGanancias = ebit - iibb - impCheque;
    const ganancias = preGanancias > 0 ? preGanancias * taxes.ganancias / 100 : 0;
    const netIncome = preGanancias - ganancias;
    
    pnl.push({
      month: i, label: MONTHS_LABELS[i % 12] + " " + (Math.floor(i/12)+1),
      revenueGross, revenueNet, cmv, grossProfit, payroll: payrollMonthly[i], opex: opexMonthly[i],
      totalOpex, amort: amortMonthly[i], ebitda, ebit, iibb, impCheque, ganancias, netIncome,
      marginGross: revenueNet > 0 ? grossProfit / revenueNet * 100 : 0,
      marginEbitda: revenueNet > 0 ? ebitda / revenueNet * 100 : 0,
      marginNet: revenueNet > 0 ? netIncome / revenueNet * 100 : 0,
      units: unitsSold[i], cai: cai[i], tc: tc[i], inflation: inflation[i] || inflation[0]
    });
    
    const opFlow = netIncome + amortMonthly[i];
    const invFlow = i === 0 ? -totalCapex : 0;
    const netFlow = opFlow + invFlow;
    cumCash += opFlow + (i === 0 ? 0 : 0);
    
    cashFlow.push({ month: i, label: MONTHS_LABELS[i % 12] + " " + (Math.floor(i/12)+1), opFlow, invFlow, netFlow, cumCash });
  }
  
  // KPIs
  const discountRate = 0.03; // monthly ~3%
  let npv = -totalCapex;
  for (let i = 0; i < N; i++) npv += (pnl[i].netIncome + amortMonthly[i]) / Math.pow(1 + discountRate, i + 1);
  
  const paybackMonth = cashFlow.findIndex(c => c.cumCash >= 0);
  const totalRevenue = pnl.reduce((a,b) => a + b.revenueNet, 0);
  const totalNetIncome = pnl.reduce((a,b) => a + b.netIncome, 0);
  const roi = totalCapex > 0 ? (totalNetIncome / totalCapex) * 100 : 0;
  const avgEbitdaMargin = pnl.reduce((a,b) => a + b.marginEbitda, 0) / N;
  
  // Breakeven (simplified: fixed costs / (avg price - avg variable cost))
  const avgFixedCosts = (payrollMonthly.reduce((a,b)=>a+b,0) + opexMonthly.reduce((a,b)=>a+b,0)) / N;
  const avgRevPerUnit = totalRevenue / Math.max(1, unitsSold.reduce((a,b)=>a+b,0));
  const avgCostPerUnit = cmvMonthly.reduce((a,b)=>a+b,0) / Math.max(1, unitsSold.reduce((a,b)=>a+b,0));
  const breakeven = avgRevPerUnit > avgCostPerUnit ? Math.ceil(avgFixedCosts / (avgRevPerUnit - avgCostPerUnit)) : 0;
  
  const lastMonth = pnl[N-1];
  const burnRate = lastMonth && lastMonth.netIncome < 0 ? -lastMonth.netIncome : 0;
  const runway = burnRate > 0 && cumCash > 0 ? Math.round(cumCash / burnRate) : null;
  
  return { pnl, cashFlow, kpis: { npv, paybackMonth, roi, avgEbitdaMargin, breakeven, totalCapex, totalRevenue, totalNetIncome, burnRate, runway, lastCumCash: cashFlow[N-1]?.cumCash || 0 }, cai, tc };
}

// ══════════════════════════════════════════════════════════════
// STYLES
// ══════════════════════════════════════════════════════════════
const colors = {
  bg: "#0B1120", bgCard: "#111827", bgCardHover: "#1a2332",
  sidebar: "#0D1528", sidebarActive: "#1B3A5C",
  primary: "#3B82F6", primaryLight: "#60A5FA", primaryDark: "#1D4ED8",
  accent: "#10B981", accentWarm: "#F59E0B",
  danger: "#EF4444", dangerLight: "#FCA5A5",
  text: "#F1F5F9", textMuted: "#94A3B8", textDim: "#64748B",
  border: "#1E293B", borderLight: "#334155",
  green: "#22C55E", red: "#EF4444", yellow: "#EAB308",
  chartBlue: "#3B82F6", chartGreen: "#10B981", chartYellow: "#F59E0B", chartRed: "#EF4444", chartPurple: "#8B5CF6",
};

// ══════════════════════════════════════════════════════════════
// COMPONENTS
// ══════════════════════════════════════════════════════════════

const fmt = (n, dec=0) => {
  if (n === null || n === undefined || isNaN(n)) return "-";
  const abs = Math.abs(n);
  if (abs >= 1e9) return (n < 0 ? "-" : "") + "$" + (abs/1e9).toFixed(1) + "B";
  if (abs >= 1e6) return (n < 0 ? "-" : "") + "$" + (abs/1e6).toFixed(1) + "M";
  if (abs >= 1e3) return (n < 0 ? "-" : "") + "$" + (abs/1e3).toFixed(dec > 0 ? dec : 0) + "K";
  return (n < 0 ? "-" : "") + "$" + abs.toFixed(dec);
};
const fmtP = (n) => (n||0).toFixed(1) + "%";
const fmtN = (n) => n === null ? "N/A" : typeof n === "number" ? n.toLocaleString("es-AR") : n;

function KPICard({ title, value, subtitle, trend, color }) {
  const trendColor = trend === "up" ? colors.green : trend === "down" ? colors.red : colors.textMuted;
  const trendIcon = trend === "up" ? "▲" : trend === "down" ? "▼" : "●";
  return (
    <div style={{ background: colors.bgCard, borderRadius: 12, padding: "18px 20px", border: `1px solid ${colors.border}`, flex: 1, minWidth: 160 }}>
      <div style={{ fontSize: 11, color: colors.textMuted, textTransform: "uppercase", letterSpacing: 1, marginBottom: 8, fontFamily: "'JetBrains Mono', monospace" }}>{title}</div>
      <div style={{ fontSize: 26, fontWeight: 800, color: color || colors.text, fontFamily: "'Space Grotesk', sans-serif", lineHeight: 1.1 }}>{value}</div>
      {subtitle && <div style={{ fontSize: 12, color: trendColor, marginTop: 6, display: "flex", alignItems: "center", gap: 4 }}>
        <span>{trendIcon}</span> {subtitle}
      </div>}
    </div>
  );
}

function MiniInput({ label, value, onChange, suffix, width, type="number", step }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      {label && <label style={{ fontSize: 11, color: colors.textMuted, fontFamily: "'JetBrains Mono', monospace" }}>{label}</label>}
      <div style={{ display: "flex", alignItems: "center", background: colors.bg, borderRadius: 6, border: `1px solid ${colors.border}`, overflow: "hidden" }}>
        <input type={type} value={value} onChange={e => onChange(type === "number" ? parseFloat(e.target.value) || 0 : e.target.value)} step={step}
          style={{ background: "transparent", border: "none", color: colors.text, padding: "8px 10px", width: width || 80, outline: "none", fontSize: 13, fontFamily: "'JetBrains Mono', monospace" }} />
        {suffix && <span style={{ fontSize: 11, color: colors.textDim, paddingRight: 8 }}>{suffix}</span>}
      </div>
    </div>
  );
}

function SectionTitle({ children, icon }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
      {icon && <span style={{ fontSize: 20 }}>{icon}</span>}
      <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: colors.text, fontFamily: "'Space Grotesk', sans-serif" }}>{children}</h2>
    </div>
  );
}

function TabBar({ tabs, active, onChange }) {
  return (
    <div style={{ display: "flex", gap: 2, background: colors.bg, borderRadius: 10, padding: 3, marginBottom: 16 }}>
      {tabs.map(t => (
        <button key={t.id} onClick={() => onChange(t.id)}
          style={{ flex: 1, padding: "8px 12px", borderRadius: 8, border: "none", cursor: "pointer", fontSize: 12, fontWeight: 600,
            background: active === t.id ? colors.primary : "transparent",
            color: active === t.id ? "#fff" : colors.textMuted,
            fontFamily: "'Space Grotesk', sans-serif", transition: "all .2s" }}>
          {t.icon && <span style={{ marginRight: 4 }}>{t.icon}</span>}{t.label}
        </button>
      ))}
    </div>
  );
}

function DataTable({ headers, rows, highlight }) {
  return (
    <div style={{ overflowX: "auto", borderRadius: 10, border: `1px solid ${colors.border}` }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12, fontFamily: "'JetBrains Mono', monospace" }}>
        <thead>
          <tr>{headers.map((h,i) => (
            <th key={i} style={{ padding: "10px 12px", textAlign: i === 0 ? "left" : "right", color: colors.textMuted,
              background: colors.bgCard, borderBottom: `1px solid ${colors.border}`, fontSize: 10, textTransform: "uppercase", letterSpacing: 0.5,
              position: i === 0 ? "sticky" : undefined, left: i === 0 ? 0 : undefined, zIndex: i === 0 ? 2 : undefined }}>{h}</th>
          ))}</tr>
        </thead>
        <tbody>{rows.map((row, ri) => (
          <tr key={ri} style={{ background: highlight && highlight(row, ri) ? "rgba(59,130,246,0.08)" : ri % 2 === 0 ? colors.bg : colors.bgCard }}>
            {row.map((cell, ci) => (
              <td key={ci} style={{ padding: "8px 12px", textAlign: ci === 0 ? "left" : "right", color: typeof cell === "string" && cell.startsWith("-") ? colors.red : colors.text,
                borderBottom: `1px solid ${colors.border}`, whiteSpace: "nowrap",
                position: ci === 0 ? "sticky" : undefined, left: ci === 0 ? 0 : undefined, background: ci === 0 ? (ri % 2 === 0 ? colors.bg : colors.bgCard) : undefined,
                fontWeight: highlight && highlight(row, ri) ? 700 : 400, zIndex: ci === 0 ? 1 : undefined }}>{cell}</td>
            ))}
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

const chartTooltipStyle = { contentStyle: { background: colors.bgCard, border: `1px solid ${colors.border}`, borderRadius: 8, fontSize: 12, color: colors.text, fontFamily: "'JetBrains Mono', monospace" } };

// ══════════════════════════════════════════════════════════════
// MODULE VIEWS
// ══════════════════════════════════════════════════════════════

function DashboardView({ sim, config }) {
  const { kpis, pnl, cashFlow } = sim;
  const chartData = pnl.filter((_,i) => i % (config.months > 36 ? 3 : 1) === 0).map(p => ({
    name: p.label, ingresos: Math.round(p.revenueNet), costos: Math.round(p.cmv + p.totalOpex), resultado: Math.round(p.netIncome)
  }));
  const cfData = cashFlow.filter((_,i) => i % (config.months > 36 ? 3 : 1) === 0).map(c => ({
    name: c.label, flujo: Math.round(c.opFlow), acumulado: Math.round(c.cumCash)
  }));
  const marginData = pnl.filter((_,i) => i % (config.months > 36 ? 3 : 1) === 0).map(p => ({
    name: p.label, bruto: +p.marginGross.toFixed(1), ebitda: +p.marginEbitda.toFixed(1), neto: +p.marginNet.toFixed(1)
  }));
  const costBreakdown = [
    { name: "CMV", value: Math.round(pnl.reduce((a,b)=>a+b.cmv,0)), color: colors.chartBlue },
    { name: "Sueldos", value: Math.round(pnl.reduce((a,b)=>a+b.payroll,0)), color: colors.chartGreen },
    { name: "OPEX", value: Math.round(pnl.reduce((a,b)=>a+b.opex,0)), color: colors.chartYellow },
    { name: "Impuestos", value: Math.round(pnl.reduce((a,b)=>a+b.iibb+b.impCheque+b.ganancias,0)), color: colors.chartRed },
  ];

  return (
    <div>
      <SectionTitle icon="📊">Dashboard General</SectionTitle>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12, marginBottom: 20 }}>
        <KPICard title="VAN" value={fmt(kpis.npv)} subtitle={kpis.npv > 0 ? "Proyecto viable" : "Proyecto no viable"} trend={kpis.npv > 0 ? "up" : "down"} color={kpis.npv > 0 ? colors.green : colors.red} />
        <KPICard title="ROI" value={fmtP(kpis.roi)} subtitle="Retorno s/ inversión" trend={kpis.roi > 0 ? "up" : "down"} />
        <KPICard title="Payback" value={kpis.paybackMonth >= 0 ? `${kpis.paybackMonth} meses` : "No alcanzado"} subtitle={kpis.paybackMonth >= 0 ? "Recupero inversión" : "Flujo negativo"} trend={kpis.paybackMonth >= 0 ? "up" : "down"} />
        <KPICard title="EBITDA Prom" value={fmtP(kpis.avgEbitdaMargin)} subtitle="Margen operativo" trend={kpis.avgEbitdaMargin > 15 ? "up" : "down"} />
        <KPICard title="Breakeven" value={`${fmtN(kpis.breakeven)} u.`} subtitle="Unidades/mes equilibrio" />
        <KPICard title="Caja Final" value={fmt(kpis.lastCumCash)} trend={kpis.lastCumCash > 0 ? "up" : "down"} color={kpis.lastCumCash > 0 ? colors.green : colors.red} />
      </div>
      
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 16 }}>
        <div style={{ background: colors.bgCard, borderRadius: 12, padding: 16, border: `1px solid ${colors.border}` }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: colors.textMuted, marginBottom: 12, fontFamily: "'Space Grotesk'" }}>Ingresos vs Costos vs Resultado</div>
          <ResponsiveContainer width="100%" height={220}>
            <ComposedChart data={chartData}><CartesianGrid strokeDasharray="3 3" stroke={colors.border} />
              <XAxis dataKey="name" tick={{ fontSize: 10, fill: colors.textDim }} /><YAxis tick={{ fontSize: 10, fill: colors.textDim }} tickFormatter={v => fmt(v)} />
              <Tooltip {...chartTooltipStyle} formatter={v => fmt(v)} /><Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar dataKey="ingresos" fill={colors.chartBlue} radius={[3,3,0,0]} opacity={0.7} />
              <Bar dataKey="costos" fill={colors.chartYellow} radius={[3,3,0,0]} opacity={0.7} />
              <Line dataKey="resultado" stroke={colors.green} strokeWidth={2} dot={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <div style={{ background: colors.bgCard, borderRadius: 12, padding: 16, border: `1px solid ${colors.border}` }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: colors.textMuted, marginBottom: 12, fontFamily: "'Space Grotesk'" }}>Flujo de Caja Acumulado</div>
          <ResponsiveContainer width="100%" height={220}>
            <AreaChart data={cfData}><CartesianGrid strokeDasharray="3 3" stroke={colors.border} />
              <XAxis dataKey="name" tick={{ fontSize: 10, fill: colors.textDim }} /><YAxis tick={{ fontSize: 10, fill: colors.textDim }} tickFormatter={v => fmt(v)} />
              <Tooltip {...chartTooltipStyle} formatter={v => fmt(v)} />
              <defs><linearGradient id="cfGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor={colors.chartGreen} stopOpacity={0.3}/><stop offset="95%" stopColor={colors.chartGreen} stopOpacity={0}/></linearGradient></defs>
              <Area dataKey="acumulado" stroke={colors.chartGreen} fill="url(#cfGrad)" strokeWidth={2} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
      
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
        <div style={{ background: colors.bgCard, borderRadius: 12, padding: 16, border: `1px solid ${colors.border}` }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: colors.textMuted, marginBottom: 12, fontFamily: "'Space Grotesk'" }}>Evolución de Márgenes (%)</div>
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={marginData}><CartesianGrid strokeDasharray="3 3" stroke={colors.border} />
              <XAxis dataKey="name" tick={{ fontSize: 10, fill: colors.textDim }} /><YAxis tick={{ fontSize: 10, fill: colors.textDim }} unit="%" />
              <Tooltip {...chartTooltipStyle} /><Legend wrapperStyle={{ fontSize: 11 }} />
              <Line dataKey="bruto" stroke={colors.chartBlue} strokeWidth={2} dot={false} name="Bruto" />
              <Line dataKey="ebitda" stroke={colors.chartGreen} strokeWidth={2} dot={false} name="EBITDA" />
              <Line dataKey="neto" stroke={colors.chartPurple} strokeWidth={2} dot={false} name="Neto" />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <div style={{ background: colors.bgCard, borderRadius: 12, padding: 16, border: `1px solid ${colors.border}` }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: colors.textMuted, marginBottom: 12, fontFamily: "'Space Grotesk'" }}>Composición de Costos</div>
          <ResponsiveContainer width="100%" height={200}>
            <PieChart><Pie data={costBreakdown} cx="50%" cy="50%" innerRadius={50} outerRadius={80} dataKey="value" label={({name, percent}) => `${name} ${(percent*100).toFixed(0)}%`}>
              {costBreakdown.map((e,i) => <Cell key={i} fill={e.color} />)}
            </Pie><Tooltip {...chartTooltipStyle} formatter={v => fmt(v)} /></PieChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

function MacroView({ config, setConfig }) {
  const updateInf = (i, v) => { const inf = [...config.inflation]; inf[i] = v; setConfig({...config, inflation: inf}); };
  const updateTc = (i, v) => { const tc = [...config.exchangeRate]; tc[i] = v; setConfig({...config, exchangeRate: tc}); };
  const fillInflation = () => {
    const inf = [...config.inflation];
    for (let i = 1; i < config.months; i++) if (!inf[i]) inf[i] = inf[0];
    setConfig({...config, inflation: inf});
  };
  const applyInflationToTC = () => {
    const tc = [...config.exchangeRate];
    for (let i = 1; i < config.months; i++) tc[i] = tc[0] * config.simulation.cai[i];
    setConfig({...config, exchangeRate: tc});
  };

  const displayMonths = Math.min(config.months, 24);
  return (
    <div>
      <SectionTitle icon="🌍">Variables Macroeconómicas</SectionTitle>
      <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
        <button onClick={fillInflation} style={{ padding: "6px 14px", borderRadius: 6, border: `1px solid ${colors.border}`, background: colors.bgCard, color: colors.primaryLight, fontSize: 12, cursor: "pointer" }}>
          📋 Rellenar inflación →
        </button>
        <button onClick={applyInflationToTC} style={{ padding: "6px 14px", borderRadius: 6, border: `1px solid ${colors.border}`, background: colors.bgCard, color: colors.accentWarm, fontSize: 12, cursor: "pointer" }}>
          🔗 Vincular TC a inflación
        </button>
      </div>
      <div style={{ overflowX: "auto", borderRadius: 10, border: `1px solid ${colors.border}` }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead><tr>
            <th style={{ padding: "8px 12px", textAlign: "left", background: colors.bgCard, color: colors.textMuted, borderBottom: `1px solid ${colors.border}`, fontSize: 10, position: "sticky", left: 0, zIndex: 2 }}>Variable</th>
            {Array.from({length: displayMonths}, (_,i) => (
              <th key={i} style={{ padding: "8px 6px", textAlign: "center", background: colors.bgCard, color: colors.textMuted, borderBottom: `1px solid ${colors.border}`, fontSize: 10, minWidth: 70 }}>
                {MONTHS_LABELS[i%12]} {Math.floor(i/12)+1}
              </th>
            ))}
          </tr></thead>
          <tbody>
            <tr style={{ background: colors.bg }}>
              <td style={{ padding: "6px 12px", color: colors.text, fontWeight: 600, borderBottom: `1px solid ${colors.border}`, position: "sticky", left: 0, background: colors.bg, fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}>Inflación %</td>
              {Array.from({length: displayMonths}, (_,i) => (
                <td key={i} style={{ padding: "4px", borderBottom: `1px solid ${colors.border}` }}>
                  <input type="number" value={config.inflation[i] ?? config.inflation[0] ?? 4} step={0.1}
                    onChange={e => updateInf(i, parseFloat(e.target.value)||0)}
                    style={{ width: "100%", background: config.inflation[i] !== undefined ? "rgba(59,130,246,0.15)" : colors.bgCard, border: `1px solid ${colors.border}`, borderRadius: 4, padding: "5px 4px", color: colors.text, fontSize: 12, textAlign: "center", outline: "none", fontFamily: "'JetBrains Mono'" }} />
                </td>
              ))}
            </tr>
            <tr style={{ background: colors.bgCard }}>
              <td style={{ padding: "6px 12px", color: colors.text, fontWeight: 600, borderBottom: `1px solid ${colors.border}`, position: "sticky", left: 0, background: colors.bgCard, fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}>TC ARS/USD</td>
              {Array.from({length: displayMonths}, (_,i) => (
                <td key={i} style={{ padding: "4px", borderBottom: `1px solid ${colors.border}` }}>
                  <input type="number" value={Math.round(config.exchangeRate[i] ?? config.exchangeRate[0] ?? 1200)}
                    onChange={e => updateTc(i, parseFloat(e.target.value)||0)}
                    style={{ width: "100%", background: config.exchangeRate[i] !== undefined ? "rgba(245,158,11,0.15)" : colors.bgCard, border: `1px solid ${colors.border}`, borderRadius: 4, padding: "5px 4px", color: colors.text, fontSize: 12, textAlign: "center", outline: "none", fontFamily: "'JetBrains Mono'" }} />
                </td>
              ))}
            </tr>
            <tr style={{ background: colors.bg }}>
              <td style={{ padding: "8px 12px", color: colors.textMuted, borderBottom: `1px solid ${colors.border}`, position: "sticky", left: 0, background: colors.bg, fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}>Inflación Acum.</td>
              {Array.from({length: displayMonths}, (_,i) => (
                <td key={i} style={{ padding: "6px 4px", textAlign: "center", color: colors.textDim, borderBottom: `1px solid ${colors.border}`, fontSize: 11, fontFamily: "'JetBrains Mono'" }}>
                  {((config.simulation?.cai[i] || 1) * 100 - 100).toFixed(1)}%
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 16 }}>
        <MiniInput label="IVA" value={config.taxes.iva} onChange={v => setConfig({...config, taxes: {...config.taxes, iva: v}})} suffix="%" />
        <MiniInput label="Ingresos Brutos" value={config.taxes.iibb} onChange={v => setConfig({...config, taxes: {...config.taxes, iibb: v}})} suffix="%" step={0.1} />
        <MiniInput label="Imp. Cheque" value={config.taxes.cheque} onChange={v => setConfig({...config, taxes: {...config.taxes, cheque: v}})} suffix="%" step={0.1} />
        <MiniInput label="Ganancias" value={config.taxes.ganancias} onChange={v => setConfig({...config, taxes: {...config.taxes, ganancias: v}})} suffix="%" />
      </div>
    </div>
  );
}

function CapexView({ config, setConfig }) {
  const addItem = () => setConfig({...config, capex: [...config.capex, { name: "Nuevo activo", amount: 0, currency: "ARS", lifeYears: 5, month: 0 }]});
  const updateItem = (idx, field, val) => { const c = [...config.capex]; c[idx] = {...c[idx], [field]: val}; setConfig({...config, capex: c}); };
  const removeItem = (idx) => setConfig({...config, capex: config.capex.filter((_,i) => i !== idx)});
  const total = config.capex.reduce((a,b) => a + (b.currency === "USD" ? b.amount * (config.exchangeRate[b.month||0]||1200) : b.amount), 0);
  
  return (
    <div>
      <SectionTitle icon="🏗️">Inversión Inicial (CAPEX)</SectionTitle>
      <div style={{ background: colors.bgCard, borderRadius: 12, padding: 16, border: `1px solid ${colors.border}`, marginBottom: 12 }}>
        {config.capex.map((item, i) => (
          <div key={i} style={{ display: "flex", gap: 8, alignItems: "end", marginBottom: 10, flexWrap: "wrap" }}>
            <MiniInput label="Nombre" value={item.name} onChange={v => updateItem(i, "name", v)} type="text" width={140} />
            <MiniInput label="Monto" value={item.amount} onChange={v => updateItem(i, "amount", v)} width={100} />
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <label style={{ fontSize: 11, color: colors.textMuted, fontFamily: "'JetBrains Mono'" }}>Moneda</label>
              <select value={item.currency} onChange={e => updateItem(i, "currency", e.target.value)}
                style={{ background: colors.bg, border: `1px solid ${colors.border}`, borderRadius: 6, color: colors.text, padding: "8px", fontSize: 12 }}>
                <option value="ARS">ARS</option><option value="USD">USD</option>
              </select>
            </div>
            <MiniInput label="Vida útil" value={item.lifeYears} onChange={v => updateItem(i, "lifeYears", v)} suffix="años" width={50} />
            <button onClick={() => removeItem(i)} style={{ padding: "8px 12px", background: "rgba(239,68,68,0.15)", border: "none", borderRadius: 6, color: colors.red, cursor: "pointer", fontSize: 14, marginBottom: 0 }}>✕</button>
          </div>
        ))}
        <button onClick={addItem} style={{ padding: "8px 16px", background: "rgba(59,130,246,0.15)", border: `1px dashed ${colors.primary}`, borderRadius: 8, color: colors.primaryLight, cursor: "pointer", fontSize: 12, width: "100%" }}>+ Agregar activo</button>
      </div>
      <KPICard title="Inversión Total" value={fmt(total)} subtitle={`${config.capex.length} activos`} />
    </div>
  );
}

function HRView({ config, setConfig }) {
  const addEmp = () => setConfig({...config, employees: [...config.employees, { role: "Nuevo puesto", salary: 500000, count: 1, startMonth: 0 }]});
  const updateEmp = (idx, field, val) => { const e = [...config.employees]; e[idx] = {...e[idx], [field]: val}; setConfig({...config, employees: e}); };
  const removeEmp = (idx) => setConfig({...config, employees: config.employees.filter((_,i) => i !== idx)});
  const totalMonth0 = config.employees.reduce((a,b) => a + b.salary * (1 + TOTAL_CHARGES + SAC_PROVISION) * b.count, 0);

  return (
    <div>
      <SectionTitle icon="👥">Recursos Humanos</SectionTitle>
      <div style={{ background: colors.bgCard, borderRadius: 12, padding: 16, border: `1px solid ${colors.border}`, marginBottom: 12 }}>
        {config.employees.map((emp, i) => (
          <div key={i} style={{ display: "flex", gap: 8, alignItems: "end", marginBottom: 10, flexWrap: "wrap" }}>
            <MiniInput label="Puesto" value={emp.role} onChange={v => updateEmp(i, "role", v)} type="text" width={140} />
            <MiniInput label="Sueldo bruto" value={emp.salary} onChange={v => updateEmp(i, "salary", v)} width={110} suffix="ARS" />
            <MiniInput label="Cantidad" value={emp.count} onChange={v => updateEmp(i, "count", v)} width={50} />
            <MiniInput label="Mes inicio" value={emp.startMonth} onChange={v => updateEmp(i, "startMonth", v)} width={50} />
            <button onClick={() => removeEmp(i)} style={{ padding: "8px 12px", background: "rgba(239,68,68,0.15)", border: "none", borderRadius: 6, color: colors.red, cursor: "pointer", fontSize: 14 }}>✕</button>
          </div>
        ))}
        <button onClick={addEmp} style={{ padding: "8px 16px", background: "rgba(59,130,246,0.15)", border: `1px dashed ${colors.primary}`, borderRadius: 8, color: colors.primaryLight, cursor: "pointer", fontSize: 12, width: "100%" }}>+ Agregar puesto</button>
      </div>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <KPICard title="Costo Laboral Mes 1" value={fmt(totalMonth0)} subtitle={`${config.employees.reduce((a,b)=>a+b.count,0)} personas`} />
        <KPICard title="Cargas Sociales" value={fmtP(TOTAL_CHARGES*100)} subtitle="s/ sueldo bruto" />
        <KPICard title="+ SAC Provisión" value={fmtP(SAC_PROVISION*100)} subtitle="Aguinaldo mensual" />
      </div>
      <div style={{ background: colors.bgCard, borderRadius: 10, padding: 12, border: `1px solid ${colors.border}`, marginTop: 12 }}>
        <div style={{ fontSize: 11, color: colors.textMuted, marginBottom: 8, fontFamily: "'JetBrains Mono'" }}>DESGLOSE CARGAS SOCIALES</div>
        {Object.entries(SOCIAL_CHARGES).map(([k,v]) => (
          <div key={k} style={{ display: "flex", justifyContent: "space-between", padding: "4px 0", fontSize: 12, color: colors.textDim }}>
            <span style={{ textTransform: "capitalize" }}>{k}</span><span>{(v*100).toFixed(2)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function OpexView({ config, setConfig }) {
  const addItem = () => setConfig({...config, opex: [...config.opex, { name: "Nuevo gasto", amount: 0, currency: "ARS", adjustByInflation: true }]});
  const updateItem = (idx, field, val) => { const o = [...config.opex]; o[idx] = {...o[idx], [field]: val}; setConfig({...config, opex: o}); };
  const removeItem = (idx) => setConfig({...config, opex: config.opex.filter((_,i) => i !== idx)});

  return (
    <div>
      <SectionTitle icon="💰">Gastos Operativos</SectionTitle>
      <div style={{ background: colors.bgCard, borderRadius: 12, padding: 16, border: `1px solid ${colors.border}`, marginBottom: 12 }}>
        {config.opex.map((item, i) => (
          <div key={i} style={{ display: "flex", gap: 8, alignItems: "end", marginBottom: 10, flexWrap: "wrap" }}>
            <MiniInput label="Concepto" value={item.name} onChange={v => updateItem(i, "name", v)} type="text" width={140} />
            <MiniInput label="Monto mensual" value={item.amount} onChange={v => updateItem(i, "amount", v)} width={100} />
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <label style={{ fontSize: 11, color: colors.textMuted, fontFamily: "'JetBrains Mono'" }}>Moneda</label>
              <select value={item.currency} onChange={e => updateItem(i, "currency", e.target.value)}
                style={{ background: colors.bg, border: `1px solid ${colors.border}`, borderRadius: 6, color: colors.text, padding: "8px", fontSize: 12 }}>
                <option value="ARS">ARS</option><option value="USD">USD</option>
              </select>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <label style={{ fontSize: 11, color: colors.textMuted, fontFamily: "'JetBrains Mono'" }}>Ajuste</label>
              <select value={item.adjustByInflation ? "inflation" : "fixed"} onChange={e => updateItem(i, "adjustByInflation", e.target.value === "inflation")}
                style={{ background: colors.bg, border: `1px solid ${colors.border}`, borderRadius: 6, color: colors.text, padding: "8px", fontSize: 12 }}>
                <option value="inflation">Inflación</option><option value="fixed">Fijo</option>
              </select>
            </div>
            <button onClick={() => removeItem(i)} style={{ padding: "8px 12px", background: "rgba(239,68,68,0.15)", border: "none", borderRadius: 6, color: colors.red, cursor: "pointer", fontSize: 14 }}>✕</button>
          </div>
        ))}
        <button onClick={addItem} style={{ padding: "8px 16px", background: "rgba(59,130,246,0.15)", border: `1px dashed ${colors.primary}`, borderRadius: 8, color: colors.primaryLight, cursor: "pointer", fontSize: 12, width: "100%" }}>+ Agregar gasto</button>
      </div>
    </div>
  );
}

function ProductsView({ config, setConfig }) {
  const addProd = () => setConfig({...config, products: [...config.products, { name: "Nuevo producto", cost: 0, costCurrency: "ARS", margin: 30, baseUnits: 100 }]});
  const updateProd = (idx, field, val) => { const p = [...config.products]; p[idx] = {...p[idx], [field]: val}; setConfig({...config, products: p}); };
  const removeProd = (idx) => setConfig({...config, products: config.products.filter((_,i) => i !== idx)});
  
  // Price preview
  const previews = config.products.map(prod => {
    const cost = prod.cost;
    const priceNoTax = cost / (1 - prod.margin/100 - config.taxes.iibb/100 - config.taxes.cheque/100);
    const priceWithTax = priceNoTax * (1 + config.taxes.iva/100);
    return { cost, priceNoTax, priceWithTax, margin: prod.margin };
  });

  return (
    <div>
      <SectionTitle icon="🏷️">Productos y Precios</SectionTitle>
      <div style={{ background: colors.bgCard, borderRadius: 12, padding: 16, border: `1px solid ${colors.border}`, marginBottom: 12 }}>
        {config.products.map((prod, i) => (
          <div key={i} style={{ marginBottom: 16, paddingBottom: 16, borderBottom: i < config.products.length - 1 ? `1px solid ${colors.border}` : "none" }}>
            <div style={{ display: "flex", gap: 8, alignItems: "end", flexWrap: "wrap", marginBottom: 8 }}>
              <MiniInput label="Producto" value={prod.name} onChange={v => updateProd(i, "name", v)} type="text" width={140} />
              <MiniInput label="Costo unit." value={prod.cost} onChange={v => updateProd(i, "cost", v)} width={90} />
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <label style={{ fontSize: 11, color: colors.textMuted, fontFamily: "'JetBrains Mono'" }}>Moneda</label>
                <select value={prod.costCurrency} onChange={e => updateProd(i, "costCurrency", e.target.value)}
                  style={{ background: colors.bg, border: `1px solid ${colors.border}`, borderRadius: 6, color: colors.text, padding: "8px", fontSize: 12 }}>
                  <option value="ARS">ARS</option><option value="USD">USD</option>
                </select>
              </div>
              <MiniInput label="Margen" value={prod.margin} onChange={v => updateProd(i, "margin", v)} suffix="%" width={60} />
              <MiniInput label="Unid. base/mes" value={prod.baseUnits} onChange={v => updateProd(i, "baseUnits", v)} width={80} />
              <button onClick={() => removeProd(i)} style={{ padding: "8px 12px", background: "rgba(239,68,68,0.15)", border: "none", borderRadius: 6, color: colors.red, cursor: "pointer", fontSize: 14 }}>✕</button>
            </div>
            {previews[i] && (
              <div style={{ display: "flex", gap: 8, fontSize: 11, fontFamily: "'JetBrains Mono'", alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ color: colors.textDim }}>Costo: {fmt(previews[i].cost)}</span>
                <span style={{ color: colors.textDim }}>→</span>
                <span style={{ color: colors.accentWarm }}>Precio s/IVA: {fmt(previews[i].priceNoTax)}</span>
                <span style={{ color: colors.textDim }}>→</span>
                <span style={{ color: colors.green, fontWeight: 700 }}>PVP c/IVA: {fmt(previews[i].priceWithTax)}</span>
              </div>
            )}
          </div>
        ))}
        <button onClick={addProd} style={{ padding: "8px 16px", background: "rgba(59,130,246,0.15)", border: `1px dashed ${colors.primary}`, borderRadius: 8, color: colors.primaryLight, cursor: "pointer", fontSize: 12, width: "100%" }}>+ Agregar producto</button>
      </div>
      
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <MiniInput label="Modelo de crecimiento" value={config.salesConfig.growth} onChange={v => setConfig({...config, salesConfig: {...config.salesConfig, growth: v}})} type="text" width={100} />
        <MiniInput label="Tasa crecimiento" value={config.salesConfig.growthRate} onChange={v => setConfig({...config, salesConfig: {...config.salesConfig, growthRate: v}})} suffix={config.salesConfig.growth === "linear" ? "u/mes" : "%"} width={70} />
      </div>
    </div>
  );
}

function PnLView({ sim }) {
  const { pnl } = sim;
  const show = pnl.filter((_,i) => i % (pnl.length > 36 ? 3 : 1) === 0);
  const headers = ["Concepto", ...show.map(p => p.label)];
  const row = (name, key, isBold) => [name, ...show.map(p => {
    const v = p[key];
    return (v < 0 ? "-" : "") + fmt(Math.abs(v));
  })];
  const rows = [
    row("Ingresos Brutos", "revenueGross"), row("(-) IVA Débito", "revenueNet"), row("Ventas Netas", "revenueNet"),
    ["", ...show.map(() => "")],
    row("(-) CMV", "cmv"), row("Utilidad Bruta", "grossProfit"),
    ["", ...show.map(() => "")],
    row("(-) Sueldos + Cargas", "payroll"), row("(-) Gastos Operativos", "opex"), row("(-) Amortización", "amort"),
    row("EBITDA", "ebitda"), row("EBIT", "ebit"),
    ["", ...show.map(() => "")],
    row("(-) IIBB", "iibb"), row("(-) Imp. Cheque", "impCheque"), row("(-) Ganancias", "ganancias"),
    row("RESULTADO NETO", "netIncome"),
    ["", ...show.map(() => "")],
    ["Margen Bruto", ...show.map(p => fmtP(p.marginGross))],
    ["Margen EBITDA", ...show.map(p => fmtP(p.marginEbitda))],
    ["Margen Neto", ...show.map(p => fmtP(p.marginNet))],
  ];
  
  return (
    <div>
      <SectionTitle icon="📋">Estado de Resultados (P&L)</SectionTitle>
      <DataTable headers={headers} rows={rows} highlight={(row) => ["EBITDA","EBIT","RESULTADO NETO","Utilidad Bruta","Ventas Netas"].includes(row[0])} />
    </div>
  );
}

function CashFlowView({ sim }) {
  const { cashFlow } = sim;
  const show = cashFlow.filter((_,i) => i % (cashFlow.length > 36 ? 3 : 1) === 0);
  const headers = ["Concepto", ...show.map(c => c.label)];
  const rows = [
    ["Flujo Operativo", ...show.map(c => fmt(c.opFlow))],
    ["Flujo Inversión", ...show.map(c => fmt(c.invFlow))],
    ["Flujo Neto", ...show.map(c => fmt(c.netFlow))],
    ["", ...show.map(() => "")],
    ["SALDO ACUMULADO", ...show.map(c => fmt(c.cumCash))],
  ];
  const cfChart = show.map(c => ({ name: c.label, operativo: Math.round(c.opFlow), acumulado: Math.round(c.cumCash) }));
  
  return (
    <div>
      <SectionTitle icon="💵">Flujo de Caja</SectionTitle>
      <div style={{ background: colors.bgCard, borderRadius: 12, padding: 16, border: `1px solid ${colors.border}`, marginBottom: 16 }}>
        <ResponsiveContainer width="100%" height={250}>
          <ComposedChart data={cfChart}><CartesianGrid strokeDasharray="3 3" stroke={colors.border} />
            <XAxis dataKey="name" tick={{ fontSize: 10, fill: colors.textDim }} /><YAxis tick={{ fontSize: 10, fill: colors.textDim }} tickFormatter={v => fmt(v)} />
            <Tooltip {...chartTooltipStyle} formatter={v => fmt(v)} /><Legend wrapperStyle={{ fontSize: 11 }} />
            <Bar dataKey="operativo" fill={colors.chartBlue} radius={[3,3,0,0]} opacity={0.6} name="Flujo Operativo" />
            <Line dataKey="acumulado" stroke={colors.chartGreen} strokeWidth={2.5} dot={false} name="Acumulado" />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <DataTable headers={headers} rows={rows} highlight={(row) => row[0] === "SALDO ACUMULADO"} />
    </div>
  );
}

function IndicatorsView({ sim }) {
  const { kpis, pnl } = sim;
  const sensData = [-30,-20,-10,0,10,20,30].map(delta => {
    const factor = 1 + delta/100;
    const adjNpv = kpis.npv * factor;
    return { name: `${delta > 0 ? "+" : ""}${delta}%`, van: Math.round(adjNpv) };
  });

  return (
    <div>
      <SectionTitle icon="📈">Indicadores Financieros</SectionTitle>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12, marginBottom: 20 }}>
        <KPICard title="VAN (Valor Actual Neto)" value={fmt(kpis.npv)} subtitle={kpis.npv > 0 ? "Genera valor" : "Destruye valor"} trend={kpis.npv > 0 ? "up" : "down"} color={kpis.npv > 0 ? colors.green : colors.red} />
        <KPICard title="ROI" value={fmtP(kpis.roi)} subtitle={`Sobre inversión de ${fmt(kpis.totalCapex)}`} trend={kpis.roi > 50 ? "up" : kpis.roi > 0 ? undefined : "down"} />
        <KPICard title="Payback" value={kpis.paybackMonth >= 0 ? `${kpis.paybackMonth} meses` : "No alcanzado"} trend={kpis.paybackMonth >= 0 && kpis.paybackMonth <= 24 ? "up" : "down"} />
        <KPICard title="Margen EBITDA Prom." value={fmtP(kpis.avgEbitdaMargin)} trend={kpis.avgEbitdaMargin > 15 ? "up" : "down"} />
        <KPICard title="Punto de Equilibrio" value={`${fmtN(kpis.breakeven)} unid/mes`} />
        <KPICard title="Ingresos Totales" value={fmt(kpis.totalRevenue)} />
        <KPICard title="Resultado Neto Total" value={fmt(kpis.totalNetIncome)} trend={kpis.totalNetIncome > 0 ? "up" : "down"} color={kpis.totalNetIncome > 0 ? colors.green : colors.red} />
        <KPICard title="Caja Acumulada Final" value={fmt(kpis.lastCumCash)} trend={kpis.lastCumCash > 0 ? "up" : "down"} color={kpis.lastCumCash > 0 ? colors.green : colors.red} />
      </div>
      <div style={{ background: colors.bgCard, borderRadius: 12, padding: 16, border: `1px solid ${colors.border}` }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: colors.textMuted, marginBottom: 12, fontFamily: "'Space Grotesk'" }}>Sensibilidad del VAN ante cambios en volumen</div>
        <ResponsiveContainer width="100%" height={200}>
          <BarChart data={sensData}><CartesianGrid strokeDasharray="3 3" stroke={colors.border} />
            <XAxis dataKey="name" tick={{ fontSize: 11, fill: colors.textDim }} /><YAxis tick={{ fontSize: 10, fill: colors.textDim }} tickFormatter={v => fmt(v)} />
            <Tooltip {...chartTooltipStyle} formatter={v => fmt(v)} />
            <Bar dataKey="van" radius={[4,4,0,0]}>
              {sensData.map((e,i) => <Cell key={i} fill={e.van >= 0 ? colors.chartGreen : colors.chartRed} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════
// MAIN APP
// ══════════════════════════════════════════════════════════════

const MODULES = [
  { id: "dashboard", icon: "📊", label: "Dashboard" },
  { id: "macro", icon: "🌍", label: "Variables Macro" },
  { id: "capex", icon: "🏗️", label: "CAPEX" },
  { id: "hr", icon: "👥", label: "Recursos Humanos" },
  { id: "opex", icon: "💰", label: "Gastos Operativos" },
  { id: "products", icon: "🏷️", label: "Productos & Precios" },
  { id: "pnl", icon: "📋", label: "Estado de Resultados" },
  { id: "cashflow", icon: "💵", label: "Flujo de Caja" },
  { id: "indicators", icon: "📈", label: "Indicadores" },
];

const DEFAULT_CONFIG = {
  projectName: "Mi Business Case",
  months: 36,
  inflation: [4, 4, 3.8, 3.5, 3.5, 3.2, 3.2, 3, 3, 2.8, 2.8, 2.5, 2.5, 2.5, 2.3, 2.3, 2, 2, 2, 2, 1.8, 1.8, 1.8, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.2, 1.2, 1.2, 1.2, 1, 1],
  exchangeRate: [1200],
  taxes: { iva: 21, iibb: 3.5, cheque: 0.6, ganancias: 35 },
  capex: [
    { name: "Refacción local", amount: 8000000, currency: "ARS", lifeYears: 10, month: 0 },
    { name: "Equipamiento", amount: 3500000, currency: "ARS", lifeYears: 5, month: 0 },
    { name: "Sistemas/Software", amount: 2500, currency: "USD", lifeYears: 3, month: 0 },
  ],
  employees: [
    { role: "Encargado", salary: 850000, count: 1, startMonth: 0 },
    { role: "Vendedor", salary: 620000, count: 2, startMonth: 0 },
    { role: "Repositor", salary: 520000, count: 1, startMonth: 3 },
  ],
  opex: [
    { name: "Alquiler", amount: 450000, currency: "ARS", adjustByInflation: true },
    { name: "Servicios (luz, gas, tel)", amount: 120000, currency: "ARS", adjustByInflation: true },
    { name: "Seguros", amount: 85000, currency: "ARS", adjustByInflation: true },
    { name: "Marketing", amount: 180000, currency: "ARS", adjustByInflation: true },
    { name: "Contabilidad", amount: 95000, currency: "ARS", adjustByInflation: true },
    { name: "Software/Hosting", amount: 150, currency: "USD", adjustByInflation: false },
    { name: "Gastos bancarios", amount: 35000, currency: "ARS", adjustByInflation: true },
  ],
  products: [
    { name: "Producto A (margen alto)", cost: 5000, costCurrency: "ARS", margin: 35, baseUnits: 200 },
    { name: "Producto B (volumen)", cost: 1800, costCurrency: "ARS", margin: 25, baseUnits: 500 },
    { name: "Producto C (importado)", cost: 8, costCurrency: "USD", margin: 40, baseUnits: 80 },
  ],
  salesConfig: { growth: "linear", growthRate: 5, seasonality: [0.8, 0.7, 0.9, 1, 1, 0.9, 0.85, 0.85, 1, 1.1, 1.2, 1.6] },
};

export default function SimuBiz() {
  const [activeModule, setActiveModule] = useState("dashboard");
  const [config, setConfig] = useState(DEFAULT_CONFIG);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const simulation = useMemo(() => {
    const sim = runSimulation(config);
    return sim;
  }, [config]);

  const enrichedConfig = useMemo(() => ({...config, simulation}), [config, simulation]);

  const renderModule = () => {
    switch (activeModule) {
      case "dashboard": return <DashboardView sim={simulation} config={config} />;
      case "macro": return <MacroView config={enrichedConfig} setConfig={setConfig} />;
      case "capex": return <CapexView config={config} setConfig={setConfig} />;
      case "hr": return <HRView config={config} setConfig={setConfig} />;
      case "opex": return <OpexView config={config} setConfig={setConfig} />;
      case "products": return <ProductsView config={config} setConfig={setConfig} />;
      case "pnl": return <PnLView sim={simulation} />;
      case "cashflow": return <CashFlowView sim={simulation} />;
      case "indicators": return <IndicatorsView sim={simulation} />;
      default: return <DashboardView sim={simulation} config={config} />;
    }
  };

  return (
    <div style={{ display: "flex", height: "100vh", background: colors.bg, fontFamily: "'Segoe UI', -apple-system, sans-serif", color: colors.text, overflow: "hidden" }}>
      <link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet" />
      
      {/* Sidebar */}
      <div style={{ width: sidebarOpen ? 220 : 56, background: colors.sidebar, borderRight: `1px solid ${colors.border}`, display: "flex", flexDirection: "column", transition: "width .2s", flexShrink: 0, overflow: "hidden" }}>
        <div style={{ padding: sidebarOpen ? "16px 16px 12px" : "16px 8px 12px", borderBottom: `1px solid ${colors.border}`, display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}
          onClick={() => setSidebarOpen(!sidebarOpen)}>
          <div style={{ width: 32, height: 32, borderRadius: 8, background: `linear-gradient(135deg, ${colors.primary}, ${colors.accent})`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16, fontWeight: 800, flexShrink: 0 }}>S</div>
          {sidebarOpen && <div>
            <div style={{ fontSize: 15, fontWeight: 800, fontFamily: "'Space Grotesk'", letterSpacing: -0.5 }}>SimuBiz</div>
            <div style={{ fontSize: 10, color: colors.textDim }}>Simulador Financiero</div>
          </div>}
        </div>
        
        <div style={{ padding: "8px 6px", flex: 1, overflowY: "auto" }}>
          {MODULES.map(m => (
            <button key={m.id} onClick={() => setActiveModule(m.id)}
              style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, padding: sidebarOpen ? "10px 12px" : "10px 0", borderRadius: 8, border: "none", cursor: "pointer",
                background: activeModule === m.id ? colors.sidebarActive : "transparent",
                color: activeModule === m.id ? colors.text : colors.textMuted,
                fontSize: 13, textAlign: "left", transition: "all .15s", justifyContent: sidebarOpen ? "flex-start" : "center",
                fontFamily: "'Space Grotesk', sans-serif", fontWeight: activeModule === m.id ? 600 : 400 }}>
              <span style={{ fontSize: 16, flexShrink: 0 }}>{m.icon}</span>
              {sidebarOpen && <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{m.label}</span>}
            </button>
          ))}
        </div>

        {sidebarOpen && (
          <div style={{ padding: "12px 14px", borderTop: `1px solid ${colors.border}`, fontSize: 10, color: colors.textDim }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
              <div style={{ width: 6, height: 6, borderRadius: "50%", background: colors.green }} />
              Motor activo
            </div>
            <div>Horizonte: {config.months} meses</div>
          </div>
        )}
      </div>

      {/* Main Content */}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        {/* Top bar */}
        <div style={{ padding: "12px 24px", borderBottom: `1px solid ${colors.border}`, display: "flex", alignItems: "center", justifyContent: "space-between", background: colors.sidebar, flexShrink: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <input value={config.projectName} onChange={e => setConfig({...config, projectName: e.target.value})}
              style={{ background: "transparent", border: "none", color: colors.text, fontSize: 16, fontWeight: 700, fontFamily: "'Space Grotesk'", outline: "none", width: 280 }} />
            <span style={{ padding: "3px 10px", borderRadius: 12, background: "rgba(16,185,129,0.15)", color: colors.accent, fontSize: 11, fontWeight: 600 }}>ESCENARIO BASE</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <MiniInput label="" value={config.months} onChange={v => setConfig({...config, months: Math.max(12, Math.min(120, v))})} suffix="meses" width={50} />
            <div style={{ padding: "6px 14px", borderRadius: 8, background: "rgba(59,130,246,0.15)", color: colors.primaryLight, fontSize: 12, fontWeight: 600, fontFamily: "'Space Grotesk'" }}>
              ⚡ Recalculo en vivo
            </div>
          </div>
        </div>

        {/* Content */}
        <div style={{ flex: 1, overflow: "auto", padding: 24 }}>
          {renderModule()}
        </div>
      </div>

      {/* Right Panel - Mini Summary */}
      <div style={{ width: 220, background: colors.sidebar, borderLeft: `1px solid ${colors.border}`, padding: "16px 12px", overflowY: "auto", flexShrink: 0, display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ fontSize: 11, color: colors.textMuted, fontWeight: 600, textTransform: "uppercase", letterSpacing: 1, fontFamily: "'JetBrains Mono'" }}>Resumen</div>
        
        {[
          { label: "Inversión", value: fmt(simulation.kpis.totalCapex), color: colors.text },
          { label: "VAN", value: fmt(simulation.kpis.npv), color: simulation.kpis.npv > 0 ? colors.green : colors.red },
          { label: "ROI", value: fmtP(simulation.kpis.roi), color: simulation.kpis.roi > 0 ? colors.green : colors.red },
          { label: "Payback", value: simulation.kpis.paybackMonth >= 0 ? `${simulation.kpis.paybackMonth}m` : "N/A", color: colors.text },
          { label: "EBITDA", value: fmtP(simulation.kpis.avgEbitdaMargin), color: colors.text },
          { label: "Breakeven", value: `${simulation.kpis.breakeven}u`, color: colors.text },
          { label: "Caja Final", value: fmt(simulation.kpis.lastCumCash), color: simulation.kpis.lastCumCash > 0 ? colors.green : colors.red },
        ].map((item, i) => (
          <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 10px", background: colors.bgCard, borderRadius: 8, border: `1px solid ${colors.border}` }}>
            <span style={{ fontSize: 11, color: colors.textMuted, fontFamily: "'JetBrains Mono'" }}>{item.label}</span>
            <span style={{ fontSize: 13, fontWeight: 700, color: item.color, fontFamily: "'JetBrains Mono'" }}>{item.value}</span>
          </div>
        ))}

        <div style={{ marginTop: 8, fontSize: 11, color: colors.textMuted, fontWeight: 600, textTransform: "uppercase", letterSpacing: 1, fontFamily: "'JetBrains Mono'" }}>Macro Mes 1</div>
        {[
          { label: "Inflación", value: `${config.inflation[0]}%` },
          { label: "TC ARS/USD", value: `$${config.exchangeRate[0] || 1200}` },
          { label: "IVA", value: `${config.taxes.iva}%` },
          { label: "IIBB", value: `${config.taxes.iibb}%` },
        ].map((item, i) => (
          <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "6px 10px", fontSize: 11, color: colors.textDim, fontFamily: "'JetBrains Mono'" }}>
            <span>{item.label}</span><span style={{ color: colors.text }}>{item.value}</span>
          </div>
        ))}
        
        <div style={{ marginTop: "auto", padding: "10px", background: "rgba(59,130,246,0.08)", borderRadius: 8, border: `1px dashed ${colors.primary}` }}>
          <div style={{ fontSize: 11, color: colors.primaryLight, fontWeight: 600, marginBottom: 4, fontFamily: "'Space Grotesk'" }}>🤖 Asistente IA</div>
          <div style={{ fontSize: 10, color: colors.textDim, lineHeight: 1.4 }}>Disponible en Plan Pro. Analiza tu business case y sugiere mejoras.</div>
        </div>
      </div>
    </div>
  );
}
