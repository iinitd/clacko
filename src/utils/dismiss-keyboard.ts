import { Keyboard, TextInput } from "react-native";

/**
 * Dismiss the keyboard and actually blur the focused input. Keyboard.dismiss()
 * alone can leave the input as first responder, so iOS may show the keyboard
 * again when a sheet closes or a workspace switches back into view.
 */
export function dismissKeyboard(): void {
  try {
    const focused = TextInput.State.currentlyFocusedInput();
    (focused as { blur?: () => void } | null)?.blur?.();
  } catch {
    // TextInput.State is unavailable on some web runtimes.
  }
  Keyboard.dismiss();
}
