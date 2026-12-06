"use client";
import { useRouter } from "next/navigation";
import { PhotoCaptureButton } from "@/components/photos/photo-capture-button";

/** Compact take-photo / library row for the project Photos tab; refreshes the grid after upload. */
export function ProjectPhotoAdd({ projectId }: { projectId: string }) {
  const router = useRouter();
  return <PhotoCaptureButton projectId={projectId} compact onUploaded={() => router.refresh()} />;
}
