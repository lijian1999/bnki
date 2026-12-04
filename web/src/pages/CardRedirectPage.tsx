// 卡片直达路由：/card/:cardId 查所在卡片集后跳转到对应卡组并直接打开预览弹窗。
import { useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { toast } from '../ui/toast';
import { useUI } from '../store';

export default function CardRedirectPage() {
  const { cardId = '' } = useParams();
  const navigate = useNavigate();
  const closeStudy = useUI((s) => s.closeStudy);

  useEffect(() => {
    if (!cardId) {
      navigate('/', { replace: true });
      return;
    }
    let cancelled = false;
    api.items
      .get(cardId)
      .then((item) => {
        if (cancelled) return;
        if (item.kind !== 'card') {
          toast('卡片不存在或已删除');
          navigate('/', { replace: true });
          return;
        }
        if (useUI.getState().study) closeStudy();
        navigate(`/deck/${encodeURIComponent(item.deckId)}?card=${encodeURIComponent(item.id)}&open=view`, { replace: true });
      })
      .catch(() => {
        if (cancelled) return;
        toast('卡片不存在或已删除');
        navigate('/', { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [cardId, navigate, closeStudy]);

  return null;
}
