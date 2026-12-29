import { v2 as cloudinary } from "cloudinary";
import fs from "fs";
import config from "../config/config";
import { recordUploadedAsset } from '../services/uploadContext.service';
import { withFileDelivery } from './mediaDelivery';

cloudinary.config({
  cloud_name: config.cloudinary.cloudName,
  api_key: config.cloudinary.apiKey,
  api_secret: config.cloudinary.apiSecret,
});

export const signFileDownload = (publicId: string) =>
  cloudinary.utils.private_download_url(publicId, "", {
    resource_type: "raw", type: "upload", expires_at: Math.floor(Date.now() / 1000) + 3600,
  });

export const deliverFiles = <T>(value: T): T =>
  withFileDelivery(value, config.cloudinary.cloudName, signFileDownload);

export const uploadToCloudinary = async (localFilePath: string) => {
  try {
    if (!localFilePath) {
      // console.log("❌ Local file path missing");
      return null;
    }

    // console.log("📤 Uploading file to Cloudinary:", localFilePath);

    // Cloudinary stores audio under the "video" resource type (streamable URLs).
    const response = await cloudinary.uploader.upload(localFilePath, {
      resource_type: /\.(jpe?g|png|webp|heic|heif)$/i.test(localFilePath) ? "image" : /\.(mp4|webm|weba|mov|mp3|m4a|aac|wav|ogg|oga|opus)$/i.test(localFilePath) ? "video" : "raw",
    });

    // console.log("✅ Upload Success:", response);

    recordUploadedAsset(response.secure_url);
    fs.unlinkSync(localFilePath);

    return response;
  } catch (error: any) {
    console.error("❌ Cloudinary Upload Error:", error);

    if (fs.existsSync(localFilePath)) {
      fs.unlinkSync(localFilePath);
    }

    return null;
  }
};

export const uploadBase64ImageToCloudinary = async (
  imageBase64: string,
  folder = "opalmer/quiz-images"
) => {
  try {
    if (!imageBase64) return null;

    const response = await cloudinary.uploader.upload(
      `data:image/png;base64,${imageBase64}`,
      {
        folder,
        resource_type: "image",
      }
    );

    recordUploadedAsset(response.secure_url);
    return response;
  } catch (error: any) {
    console.error("Cloudinary Base64 Image Upload Error:", error);
    return null;
  }
};

export const deleteFromCloudinary = async (publicId: string, resourceType: 'image' | 'video' | 'raw' = 'image', deliveryType: 'upload' | 'private' | 'authenticated' = 'upload') => {
  if (!publicId) return;
  const result = await cloudinary.uploader.destroy(publicId, { resource_type: resourceType, type: deliveryType, invalidate: true });
  if (result.result !== 'ok' && result.result !== 'not found') throw new Error('Cloudinary did not confirm deletion');
  return result;
};
