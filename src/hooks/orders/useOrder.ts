import { useQuery } from '@tanstack/react-query';
import { getOrderById } from '../../actions';

/**
 * refetchInterval: para esperar algo que cambia en el servidor (ej. el aviso de
 * pago de MercadoPago llega unos segundos después de volver a la página de gracias).
 */
export const useOrder = (orderId: number, opts: { refetchInterval?: number | false } = {}) => {
	const { data, isLoading, isError } = useQuery({
		queryKey: ['order', orderId],
		queryFn: () => getOrderById(orderId),
		enabled: !!orderId,
		retry: false,
		refetchInterval: opts.refetchInterval ?? false,
	});

	return {
		data,
		isLoading,
		isError,
	};
};
