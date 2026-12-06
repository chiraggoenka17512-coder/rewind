/**
 * Fixed ambient luminous depth backdrop behind all translucent icy crystal glass.
 * Combines deep obsidian (#04060A) with soft drifting silver & pale ice-blue light
 * fields so frosted glass panes and jagged borders catch and refract luminous depth.
 */
export function IcyAmbientBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 z-0 pointer-events-none overflow-hidden bg-[#04060A]"
    >
      {/* Light Field 1: Upper-left pale ice-blue glacial bloom */}
      <div
        className="animate-icy-drift-a absolute -top-[18%] -left-[10%] w-[74vw] h-[70vh] rounded-full blur-[95px]"
        style={{
          background:
            'radial-gradient(ellipse at 44% 48%, rgba(186, 230, 253, 0.28) 0%, rgba(186, 230, 253, 0.11) 42%, rgba(4, 6, 10, 0) 74%)',
        }}
      />

      {/* Light Field 2: Center-right cool silver luminous field */}
      <div
        className="animate-icy-drift-b absolute top-[10%] -right-[12%] w-[70vw] h-[72vh] rounded-full blur-[100px]"
        style={{
          background:
            'radial-gradient(ellipse at 52% 48%, rgba(241, 245, 249, 0.24) 0%, rgba(186, 230, 253, 0.13) 44%, rgba(4, 6, 10, 0) 76%)',
        }}
      />

      {/* Light Field 3: Center-stage luminous ice-white / pale-blue field */}
      <div
        className="animate-icy-drift-c absolute top-[20%] left-[18%] w-[64vw] h-[56vh] rounded-full blur-[105px]"
        style={{
          background:
            'radial-gradient(ellipse at 50% 50%, rgba(224, 242, 254, 0.24) 0%, rgba(186, 230, 253, 0.1) 46%, rgba(4, 6, 10, 0) 76%)',
        }}
      />

      {/* Light Field 4: Lower cool silver horizon field */}
      <div
        className="animate-icy-drift-a absolute -bottom-[18%] left-[14%] w-[68vw] h-[54vh] rounded-full blur-[105px]"
        style={{
          background:
            'radial-gradient(ellipse at 50% 50%, rgba(241, 245, 249, 0.17) 0%, rgba(186, 230, 253, 0.1) 46%, rgba(4, 6, 10, 0) 76%)',
        }}
      />

      {/* Diagonal crisp optical light ribbon caught & refracted by hero frosted glass */}
      <div
        className="absolute -top-[8%] left-[4%] w-[124vw] h-[44vh] -rotate-12 opacity-90"
        style={{
          background:
            'linear-gradient(180deg, rgba(186, 230, 253, 0) 0%, rgba(186, 230, 253, 0.09) 46%, rgba(241, 245, 249, 0.07) 56%, rgba(186, 230, 253, 0) 100%)',
        }}
      />

      {/* Faint fine architectural grid so translucent frosted glass blurs real structure behind it */}
      <div
        className="absolute inset-0"
        style={{
          backgroundImage:
            'linear-gradient(to right, rgba(186, 230, 253, 0.045) 1px, transparent 1px), linear-gradient(to bottom, rgba(186, 230, 253, 0.045) 1px, transparent 1px)',
          backgroundSize: '56px 56px',
          maskImage:
            'radial-gradient(ellipse 88% 82% at 50% 44%, rgba(0, 0, 0, 0.95) 0%, rgba(0, 0, 0, 0.35) 68%, rgba(0, 0, 0, 0.12) 100%)',
          WebkitMaskImage:
            'radial-gradient(ellipse 88% 82% at 50% 44%, rgba(0, 0, 0, 0.95) 0%, rgba(0, 0, 0, 0.35) 68%, rgba(0, 0, 0, 0.12) 100%)',
        }}
      />
    </div>
  );
}
