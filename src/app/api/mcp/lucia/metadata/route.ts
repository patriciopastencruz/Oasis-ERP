import { connectorMetadata } from "@/modules/lucia/connector/auth";

export const dynamic = "force-dynamic";

export const GET = () => connectorMetadata();
