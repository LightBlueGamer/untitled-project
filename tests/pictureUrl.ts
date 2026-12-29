export function versionedPicture(url: string): RegExp {
    const address = url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${address}${url.includes("?") ? "&" : "\\?"}v=[0-9a-f]{16}$`);
}
