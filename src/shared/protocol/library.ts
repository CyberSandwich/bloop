// The library, uploads and conversion errors (ADRs 0013, 0017, 0019).

/** The library, uploads and conversion (ADRs 0013, 0017, 0019). */
export type LibraryError =
  | "quota_exceeded"
  | "library_full"
  | "folder_changed"
  | "page_full"
  | "violence_unanswered"
  | "upload_not_found"
  | "upload_expired"
  | "part_invalid"
  | "size_mismatch"
  | "file_disabled"
  | "convert_unavailable"
  | "encrypted"
  | "upload_busy"
  | "upload_gone"
  | "export_busy"
  | "export_limit"
  | "export_paused";
