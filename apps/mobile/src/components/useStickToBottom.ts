import { useRef } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent, ScrollViewInstance } from "react-native";
import { followsBottom } from "@daimon/core";

/**
 * Una charla sigue al último mensaje mientras la persona no suba a leer. Compartido por la charla
 * de Daimon y la de los bots. `follow()` vuelve a seguir (al mandar).
 */
export function useStickToBottom() {
  const scroll = useRef<ScrollViewInstance | null>(null);
  const stick = useRef(true);
  const lastY = useRef(0);

  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const distance = contentSize.height - contentOffset.y - layoutMeasurement.height;
    stick.current = followsBottom(stick.current, contentOffset.y, lastY.current, distance);
    lastY.current = contentOffset.y;
  };
  const onContentSizeChange = () => {
    if (stick.current) scroll.current?.scrollToEnd({ animated: false });
  };
  const follow = () => {
    stick.current = true;
  };
  return { scroll, onScroll, onContentSizeChange, follow };
}
