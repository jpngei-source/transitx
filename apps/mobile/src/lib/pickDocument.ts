// Taking a photo of a document, or choosing a file, for verification uploads.

import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { acceptedMime } from "./verification";

export type Picked = { uri: string; mime: string; size?: number; base64?: string | null };

export async function takePhoto(deniedMessage: string): Promise<Picked | null> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) throw new Error(deniedMessage);
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.7, base64: true });
  if (result.canceled || !result.assets?.[0]) return null;
  const a = result.assets[0];
  // With base64 the camera always hands back JPEG data.
  return { uri: a.uri, mime: a.base64 ? "image/jpeg" : acceptedMime(a.mimeType, a.fileName) ?? "image/jpeg", size: a.fileSize, base64: a.base64 };
}

export async function chooseFile(wrongTypeMessage: string): Promise<Picked | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ["image/jpeg", "image/png", "image/heic", "application/pdf"],
    copyToCacheDirectory: true,
  });
  if (result.canceled || !result.assets?.[0]) return null;
  const a = result.assets[0];
  const mime = acceptedMime(a.mimeType, a.name);
  if (!mime) throw new Error(wrongTypeMessage);
  return { uri: a.uri, mime, size: a.size };
}
