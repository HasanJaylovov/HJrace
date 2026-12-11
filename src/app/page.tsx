import Link from "next/link";

export default function HomePage() {
  return (
    <main className="relative min-h-dvh overflow-hidden bg-[#080b0d] text-white">
      <div className="pointer-events-none absolute inset-0 opacity-30" style={{ backgroundImage: "radial-gradient(circle at 72% 28%, #caff0030, transparent 34%), linear-gradient(135deg, transparent 45%, #ffffff08 45.2%, transparent 45.6%)" }} />
      <header className="relative z-10 flex items-center justify-between px-6 py-5 sm:px-12">
        <div className="text-xl font-black italic tracking-tight"><span className="text-[#caff00]">HJ</span> RACE</div>
        <div className="rounded-full border border-[#caff00]/30 px-3 py-1 text-[10px] font-bold tracking-[0.2em] text-[#caff00]">BROWSER RACING</div>
      </header>
      <section className="relative z-10 mx-auto flex min-h-[78dvh] max-w-6xl flex-col justify-center px-6 py-12 sm:px-12">
        <p className="text-xs font-black tracking-[0.35em] text-[#caff00]">FREE TO PLAY · BUILT FOR THE WEB</p>
        <h1 className="mt-5 max-w-4xl text-6xl font-black italic leading-[0.92] tracking-tight sm:text-8xl">OWN THE<br/><span className="text-[#caff00]">RACING LINE.</span></h1>
        <p className="mt-7 max-w-xl text-base leading-7 text-white/65 sm:text-lg">HJrace — brauzerda ishlaydigan 3D poyga simulyatori. Hozir sinov trassasiga chiqing, avtomobilni boshqaring va aylana vaqtingizni yaxshilang.</p>
        <div className="mt-9 flex flex-wrap items-center gap-4">
          <Link href="/quick-race" className="rounded-xl bg-[#caff00] px-8 py-4 text-sm font-black tracking-[0.16em] text-black transition hover:bg-white">O‘YINNI BOSHLASH　↗</Link>
          <span className="text-xs text-white/40">WASD / strelkalar · Gamepad · Touch</span>
        </div>
        <div className="mt-16 grid max-w-3xl grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ["01", "3D trassa"],
            ["02", "Real vaqt fizikasi"],
            ["03", "Mobil boshqaruv"],
            ["04", "Grafika sozlamalari"],
          ].map(([n, label]) => (
            <div key={n} className="border-l border-white/15 pl-4 py-2">
              <div className="font-mono text-xs text-[#caff00]">{n}</div>
              <div className="mt-1 text-sm font-bold">{label}</div>
            </div>
          ))}
        </div>
      </section>
      <footer className="relative z-10 flex flex-wrap justify-between gap-3 border-t border-white/10 px-6 py-5 text-[10px] tracking-wider text-white/35 sm:px-12">
        <span>HJ RACE · EARLY PLAYABLE BUILD</span>
        <span>Avtomobil brendlari va modellar — huquqi tekshirilgan aktivlar asosida bosqichma-bosqich qo‘shiladi.</span>
      </footer>
    </main>
  );
}
