import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // El PDF del cierre de hostal lee el logo de la unidad desde public/.
  outputFileTracingIncludes: {
    "/api/lodging/closing/**": ["./public/business-units/**"],
    "/lodging/closing/**": ["./public/business-units/**"],
    "/api/lodging/monthly/**": ["./public/business-units/**"],
    "/api/lodging/quotations/**": ["./public/business-units/**"],
  },
  experimental: {
    // Los respaldos se validan individualmente hasta 10 MB. Este margen permite
    // enviar hasta cuatro archivos junto con los demás campos del formulario.
    serverActions: {
      bodySizeLimit: "50mb",
    },
  },
  async headers() {
    const common = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      {
        key: "Permissions-Policy",
        value: "camera=(), microphone=(), geolocation=()",
      },
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    ];
    return [
      // Todo el ERP sigue sin poder embeberse (anti-clickjacking), salvo el
      // formularios públicos de reservas de abajo (Atacama, Campestre y Modulares).
      {
        source: "/((?!reservar/(?:hostal-uruguay|hostal-oasis-campestre|hostal-oasis-modulares)).*)",
        headers: [...common, { key: "X-Frame-Options", value: "DENY" }],
      },
      // El formulario público de reservas se muestra dentro del sitio del
      // hostal (ventana emergente). Solo ese sitio puede embeberlo; para
      // agregar un dominio propio, súmalo a frame-ancestors.
      {
        source: "/reservar/:unit(hostal-uruguay|hostal-oasis-campestre|hostal-oasis-modulares)/:path*",
        headers: [
          ...common,
          {
            key: "Content-Security-Policy",
            value:
              "frame-ancestors 'self' https://hostaloasiscalama.cl https://www.hostaloasiscalama.cl https://uruguay.hostaloasiscalama.cl https://campestre.hostaloasiscalama.cl https://patriciopastencruz.github.io",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
