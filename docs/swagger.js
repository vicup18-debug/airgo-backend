const spec = {
    openapi: '3.0.3',
    info: {
        title: 'Airgo Backend API',
        version: '1.2.0',
        description: [
            'Interactive reference for the Airgo client, property-management, and car-management APIs.',
            'The codebase is a modular monolith; public endpoint paths remain stable across modules.',
            'A person has one shared Airgo identity and may hold independently approved memberships in multiple apps.',
            '',
            'Protected operations accept a JWT as `Authorization: Bearer <token>`. Booking-scoped operations also accept the booking token returned when a guest booking is created.',
            '',
            'All monetary values are in Nigerian naira unless a field explicitly says it is in kobo.'
        ].join('\n'),
        contact: { name: 'Airgo', url: 'https://airgo.ng' }
    },
    servers: [
        { url: '/', description: 'Current server' },
        { url: 'https://airgo-backend.onrender.com', description: 'Production' }
    ],
    'x-airgo-modules': {
        client: { entrypoint: 'modules/client/index.js', description: 'Customer discovery, booking, payment, ride, and chat APIs' },
        propertyManagement: { entrypoint: 'modules/property-management/index.js', description: 'Hotel and apartment inventory and partner operations' },
        carManagement: { entrypoint: 'modules/car-management/index.js', description: 'Vehicle fleet and driver operations' },
        core: { entrypoint: 'core/index.js', description: 'Shared authentication, user, affiliate, and newsletter APIs' }
    },
    tags: [
        ['System', 'Health and service metadata'],
        ['Authentication', 'Account registration, login, verification, and recovery'],
        ['App Access', 'Cross-app enrollment, sessions, roles, and approvals'],
        ['Discovery', 'Home, destination, stay, and location discovery'],
        ['Hotels', 'Hotel and property catalogue'],
        ['Rooms', 'Room inventory'],
        ['Bookings', 'Booking lifecycle, trip workflow, and invoices'],
        ['Payments', 'Checkout, verification, and Paystack webhooks'],
        ['Rides', 'Ride requests and driver bidding'],
        ['Cars', 'Cars, airport shuttles, and fleet inventory'],
        ['Drivers', 'Driver location and notification registration'],
        ['Chat', 'Booking conversations'],
        ['Users', 'User devices, bank setup, and dashboard statistics'],
        ['Partners', 'Hotel partner mobile portal'],
        ['Affiliates', 'Affiliate applications and commissions'],
        ['Coupons', 'Promotional codes'],
        ['Newsletter', 'Subscriptions and broadcasts'],
        ['Phone', 'Guest phone verification']
    ].map(([name, description]) => ({ name, description })),
    paths: {},
    components: {
        securitySchemes: {
            bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
            paystackSignature: { type: 'apiKey', in: 'header', name: 'x-paystack-signature' }
        },
        parameters: {
            Id: { name: 'id', in: 'path', required: true, description: 'MongoDB document ID', schema: { type: 'string', example: '665f1f37aa12bb34cc56dd78' } },
            UserId: { name: 'userId', in: 'path', required: true, schema: { type: 'string' } },
            PartnerId: { name: 'partnerId', in: 'path', required: true, schema: { type: 'string' } },
            BookingId: { name: 'bookingId', in: 'path', required: true, schema: { type: 'string' } },
            Email: { name: 'email', in: 'path', required: true, schema: { type: 'string', format: 'email' } },
            Token: { name: 'token', in: 'path', required: true, schema: { type: 'string' } },
            Reference: { name: 'reference', in: 'path', required: true, schema: { type: 'string' } }
        },
        responses: {
            BadRequest: { description: 'Invalid request', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
            Unauthorized: { description: 'Missing or invalid credentials', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
            Forbidden: { description: 'The account does not have permission', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
            NotFound: { description: 'Resource not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
            ServerError: { description: 'Unexpected server error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } }
        },
        schemas: {
            Error: {
                type: 'object',
                properties: { code: { type: 'string' }, message: { type: 'string' }, error: { type: 'string' } },
                example: { message: 'The request could not be completed.' }
            },
            Message: { type: 'object', properties: { message: { type: 'string' } } },
            User: {
                type: 'object',
                properties: {
                    _id: { type: 'string' }, name: { type: 'string' }, email: { type: 'string', format: 'email' },
                    phoneNumber: { type: 'string' }, role: { type: 'string', enum: ['client', 'user', 'partner', 'driver', 'admin', 'superadmin'] },
                    partnerType: { type: 'string' }, businessName: { type: 'string' }, city: { type: 'string' },
                    isEmailVerified: { type: 'boolean' }, isApproved: { type: 'boolean' }, isActive: { type: 'boolean' }
                }
            },
            AuthResponse: {
                type: 'object',
                properties: {
                    token: { type: 'string' }, user: { $ref: '#/components/schemas/User' }, message: { type: 'string' },
                    app: { type: 'string', enum: ['client', 'vehicle', 'property'], nullable: true },
                    membershipRole: { type: 'string' }, membership: { $ref: '#/components/schemas/AppMembership' },
                    enrollmentRequired: { type: 'boolean' }, nextAction: { type: 'string' }
                }
            },
            LoginRequest: {
                type: 'object', required: ['email', 'password'],
                properties: {
                    email: { type: 'string', format: 'email' }, password: { type: 'string', format: 'password' },
                    app: { type: 'string', enum: ['client', 'vehicle', 'property', 'rides', 'hotel-partner', 'web'], description: 'Requests an app-scoped session. When omitted, the legacy role response is returned.' }
                }
            },
            AppMembership: {
                type: 'object',
                properties: {
                    id: { type: 'string', nullable: true }, app: { type: 'string', enum: ['client', 'vehicle', 'property'] },
                    role: { type: 'string', enum: ['customer', 'driver', 'dispatcher', 'fleet-manager', 'car-hire-partner', 'property-owner', 'property-manager', 'property-staff'] },
                    status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'suspended'] },
                    organizationId: { type: 'string', nullable: true }
                }
            },
            EnrollmentRequest: {
                type: 'object', required: ['app', 'role'],
                properties: {
                    app: { type: 'string', enum: ['vehicle', 'property'] },
                    role: { type: 'string', enum: ['driver', 'dispatcher', 'fleet-manager', 'car-hire-partner', 'property-owner', 'property-manager', 'property-staff'] },
                    city: { type: 'string' }, businessName: { type: 'string' }, businessAddress: { type: 'string' },
                    partnerType: { type: 'string', enum: ['hotel', 'apartment', 'car', 'shuttle'] },
                    idDocumentDataUrl: { type: 'string' }, cacCertificateDataUrl: { type: 'string' },
                    driversLicenseUrl: { type: 'string' }, vehicle: { type: 'object', additionalProperties: true }
                }
            },
            RegisterRequest: {
                type: 'object', required: ['name', 'email', 'password', 'phone'],
                properties: {
                    name: { type: 'string' }, email: { type: 'string', format: 'email' }, password: { type: 'string', format: 'password', minLength: 8 },
                    phone: { type: 'string' }, role: { type: 'string', enum: ['client', 'partner', 'driver'] }, city: { type: 'string' }, partnerType: { type: 'string' },
                    businessName: { type: 'string' }, businessAddress: { type: 'string' }, app: { type: 'string', enum: ['rides', 'hotel-partner', 'vehicle', 'web'], description: 'Calling application. Vehicle partner and driver registrations enter pending approval.' }
                }
            },
            PartnerRegisterRequest: {
                allOf: [
                    { $ref: '#/components/schemas/RegisterRequest' },
                    { type: 'object', required: ['name', 'email', 'password', 'phone', 'city', 'accountNumber'], properties: {
                        phone: { type: 'string' }, bankName: { type: 'string' }, bankCode: { type: 'string' },
                        accountNumber: { type: 'string', pattern: '^\\d{10}$' }, accountName: { type: 'string' }, cacNumber: { type: 'string' },
                        idDocumentDataUrl: { type: 'string', description: 'Base64 data URL' }, cacCertificateDataUrl: { type: 'string', description: 'Base64 data URL' }
                    } }
                ]
            },
            Hotel: {
                type: 'object',
                properties: {
                    _id: { type: 'string' }, partnerId: { type: 'string' }, name: { type: 'string' }, propertyType: { type: 'string' },
                    location: { type: 'string' }, city: { type: 'string' }, state: { type: 'string' }, description: { type: 'string' },
                    images: { type: 'array', items: { type: 'string' } }, amenities: { type: 'array', items: { type: 'string' } },
                    pricePerNight: { type: 'number' }, availableRooms: { type: 'integer' }, isApproved: { type: 'boolean' }, isActive: { type: 'boolean' }
                }
            },
            Room: {
                type: 'object',
                properties: {
                    _id: { type: 'string' }, partnerId: { type: 'string' }, hotelName: { type: 'string' }, name: { type: 'string' },
                    roomType: { type: 'string' }, sleeps: { type: 'integer' }, netPrice: { type: 'number' }, pricePerNight: { type: 'number' },
                    totalAllocated: { type: 'integer' }, amenities: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
                    images: { type: 'array', items: { type: 'string' } }, isRefundable: { type: 'boolean' }, isApproved: { type: 'boolean' }
                }
            },
            Car: {
                type: 'object',
                properties: {
                    _id: { type: 'string' }, partnerId: { type: 'string' }, name: { type: 'string' }, brand: { type: 'string' }, model: { type: 'string' },
                    vehicleType: { type: 'string' }, city: { type: 'string' }, capacity: { type: 'integer' }, price: { type: 'number' },
                    images: { type: 'array', items: { type: 'string' } }, isApproved: { type: 'boolean' }, isAvailable: { type: 'boolean' }
                }
            },
            Booking: {
                type: 'object',
                properties: {
                    _id: { type: 'string' }, userId: { type: 'string' }, partnerId: { type: 'string' }, itemId: { type: 'string' },
                    bookingType: { type: 'string' }, itemName: { type: 'string' }, clientName: { type: 'string' }, clientEmail: { type: 'string', format: 'email' },
                    checkIn: { type: 'string', format: 'date' }, checkOut: { type: 'string', format: 'date' }, rooms: { type: 'integer' },
                    totalPrice: { type: 'number' }, status: { type: 'string' }, paymentStatus: { type: 'string' }, paymentReference: { type: 'string' },
                    refundStatus: { type: 'string' }, pickupCoords: { $ref: '#/components/schemas/GeoJsonPoint' }, dropoffCoords: { $ref: '#/components/schemas/GeoJsonPoint' }, createdAt: { type: 'string', format: 'date-time' }
                }
            },
            RideRequest: {
                type: 'object',
                properties: {
                    _id: { type: 'string' }, userId: { type: 'string' }, fromAddress: { type: 'string' }, toAddress: { type: 'string' },
                    pickupCoords: { $ref: '#/components/schemas/GeoJsonPoint' }, dropoffCoords: { $ref: '#/components/schemas/GeoJsonPoint' },
                    requestType: { type: 'string', enum: ['ride', 'delivery'] },
                    deliveryDetails: {
                        type: 'object', properties: {
                            packageSize: { type: 'string', enum: ['Document', 'Small', 'Medium', 'Large'] }, fragile: { type: 'boolean' },
                            description: { type: 'string' }, recipientName: { type: 'string' }, recipientPhone: { type: 'string' }, payer: { type: 'string', enum: ['pickup', 'dropoff'] }
                        }
                    },
                    offeredPrice: { type: 'string' }, status: { type: 'string' }, driverOffers: { type: 'array', items: { type: 'object' } }
                }
            },
            Coordinates: {
                type: 'object', required: ['latitude', 'longitude'],
                properties: { latitude: { type: 'number', minimum: -90, maximum: 90 }, longitude: { type: 'number', minimum: -180, maximum: 180 } }
            },
            RegisteredVehicle: {
                type: 'object',
                properties: { make: { type: 'string' }, colour: { type: 'string' }, plate: { type: 'string' } }
            },
            GeoJsonPoint: {
                type: 'object', required: ['type', 'coordinates'],
                properties: {
                    type: { type: 'string', enum: ['Point'] },
                    coordinates: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' }, description: '[longitude, latitude]' }
                }
            },
            StaySearchResponse: {
                type: 'object', properties: {
                    stays: { type: 'array', items: { $ref: '#/components/schemas/Hotel' } },
                    count: { type: 'integer' }, destination: { type: 'string' }
                }
            },
            QuoteRequest: {
                type: 'object', required: ['roomId', 'checkIn', 'checkOut', 'rooms'],
                properties: { roomId: { type: 'string' }, checkIn: { type: 'string', format: 'date' }, checkOut: { type: 'string', format: 'date' }, rooms: { type: 'integer', minimum: 1 } }
            },
            BookingCreateRequest: {
                type: 'object',
                properties: {
                    userId: { type: 'string' }, partnerId: { type: 'string' }, itemId: { type: 'string' }, bookingType: { type: 'string' },
                    clientName: { type: 'string' }, clientEmail: { type: 'string', format: 'email' }, clientPhone: { type: 'string' },
                    checkIn: { type: 'string', format: 'date' }, checkOut: { type: 'string', format: 'date' }, rooms: { type: 'integer' },
                    pickupLocation: { type: 'string' }, dropoffLocation: { type: 'string' }, proposedPrice: { type: 'number' },
                    phoneVerificationToken: { type: 'string' }, couponCode: { type: 'string' }, affiliateCode: { type: 'string' }
                }
            },
            PaymentInitializeRequest: {
                type: 'object', required: ['bookingId'],
                properties: { bookingId: { type: 'string' }, method: { type: 'string', example: 'card' } }
            },
            Rating: {
                type: 'object', required: ['score'],
                properties: {
                    score: { type: 'integer', minimum: 1, maximum: 5 },
                    review: { type: 'string', maxLength: 500 }
                }
            },
            EarningsSummary: {
                type: 'object',
                properties: {
                    totalEarnings: { type: 'number' }, pending: { type: 'number' },
                    paidOut: { type: 'number' }, failed: { type: 'number' }
                }
            },
            Page: {
                type: 'object',
                properties: { hasMore: { type: 'boolean' }, nextCursor: { type: 'string', nullable: true }, limit: { type: 'integer' } }
            }
        }
    }
};

const bearer = [{ bearerAuth: [] }];
const json = schema => ({ 'application/json': { schema } });
const ref = name => ({ $ref: `#/components/schemas/${name}` });
const body = schema => ({ required: true, content: json(typeof schema === 'string' ? ref(schema) : schema) });
const query = (name, schema = { type: 'string' }, description) => ({ name, in: 'query', required: false, schema, ...(description ? { description } : {}) });

function add(method, path, tag, summary, options = {}) {
    const inferredParams = [...path.matchAll(/\{([^}]+)\}/g)].map(([, name]) => {
        const known = { id: 'Id', userId: 'UserId', partnerId: 'PartnerId', bookingId: 'BookingId', email: 'Email', token: 'Token', reference: 'Reference' };
        return known[name] ? { $ref: `#/components/parameters/${known[name]}` } : { name, in: 'path', required: true, schema: { type: 'string' } };
    });
    const successSchema = options.response || ref('Message');
    const responses = options.responses || {
        [options.status || (method === 'post' ? '201' : method === 'delete' ? '204' : '200')]: {
            description: options.success || 'Successful response',
            ...(method === 'delete' && !options.response ? {} : { content: json(successSchema) })
        },
        '400': { $ref: '#/components/responses/BadRequest' },
        ...(options.security ? { '401': { $ref: '#/components/responses/Unauthorized' }, '403': { $ref: '#/components/responses/Forbidden' } } : {}),
        '500': { $ref: '#/components/responses/ServerError' }
    };
    spec.paths[path] ||= {};
    spec.paths[path][method] = {
        tags: [tag], summary, operationId: options.operationId || `${method}${path.replace(/[^a-zA-Z0-9]+(.)/g, (_, c) => c.toUpperCase())}`,
        ...(options.description ? { description: options.description } : {}),
        ...(options.security ? { security: options.security === true ? bearer : options.security } : {}),
        ...((inferredParams.length || options.parameters) ? { parameters: [...inferredParams, ...(options.parameters || [])] } : {}),
        ...(options.body ? { requestBody: body(options.body) } : {}), responses
    };
}

// System
add('get', '/', 'System', 'Check API health', { status: '200', response: { type: 'string', example: 'Airgo Engine is running perfectly on Production!' } });

// Authentication
add('post', '/api/auth/register', 'Authentication', 'Create a shared Airgo identity and its first app membership', { description: 'Returns ACCOUNT_EXISTS with nextAction LOGIN_AND_ENROLL when the email belongs to an existing identity.', body: 'RegisterRequest', status: '201', response: { type: 'object', properties: { message: { type: 'string' }, userId: { type: 'string' }, role: { type: 'string' }, membership: { $ref: '#/components/schemas/AppMembership' } } } });
add('post', '/api/auth/login', 'Authentication', 'Log in to an Airgo app', { description: 'Authenticates the shared identity and resolves the independently approved membership for the requested app.', body: 'LoginRequest', response: 'AuthResponse', status: '200' });
add('post', '/api/auth/partner-register', 'Authentication', 'Submit a hotel partner application', { body: 'PartnerRegisterRequest', response: 'AuthResponse' });
add('post', '/api/auth/partner-login', 'Authentication', 'Log in to the hotel partner portal', { body: 'LoginRequest', response: 'AuthResponse', status: '200' });
add('get', '/api/auth/partner-application/{id}', 'Authentication', 'Check partner application status', { parameters: [query('token', { type: 'string' }, 'Application status token')], response: { type: 'object' } });
add('get', '/api/auth/partner-session', 'Authentication', 'Get the active partner session', { security: true, response: 'User' });
add('post', '/api/auth/verify-email', 'Authentication', 'Verify an email address', { body: { type: 'object', required: ['token'], properties: { token: { type: 'string' } } }, status: '200' });
add('post', '/api/auth/resend-verification', 'Authentication', 'Resend the verification email', { body: { type: 'object', required: ['email'], properties: { email: { type: 'string', format: 'email' }, app: { type: 'string' } } }, status: '200' });
add('post', '/api/auth/forgot-password', 'Authentication', 'Request a password reset email', { body: { type: 'object', required: ['email'], properties: { email: { type: 'string', format: 'email' } } }, status: '200' });
add('post', '/api/auth/reset-password', 'Authentication', 'Reset a password', { body: { type: 'object', required: ['token', 'password'], properties: { token: { type: 'string' }, password: { type: 'string', minLength: 8, format: 'password' } } }, status: '200' });
add('post', '/api/auth/google', 'Authentication', 'Authenticate with Google', { body: { type: 'object', required: ['token'], properties: { token: { type: 'string', description: 'Google ID token' } } }, response: 'AuthResponse', status: '200' });
add('post', '/api/auth/support', 'Authentication', 'Send a support request', { body: { type: 'object', required: ['email', 'message'], properties: { name: { type: 'string' }, email: { type: 'string', format: 'email' }, subject: { type: 'string' }, message: { type: 'string' } } }, status: '200' });
add('get', '/api/auth/profile/{id}', 'Authentication', 'Get a user profile', { security: true, response: 'User' });
add('put', '/api/auth/profile/{id}', 'Authentication', 'Update a user profile', { security: true, body: { type: 'object', additionalProperties: true }, response: 'User' });
add('delete', '/api/auth/account', 'Authentication', 'Delete and anonymize the current account', { security: true });
add('post', '/api/auth/resolve-bank-account', 'Authentication', 'Resolve a Nigerian bank account', { body: { type: 'object', required: ['accountNumber', 'bankCode'], properties: { accountNumber: { type: 'string' }, bankCode: { type: 'string' } } }, status: '200', response: { type: 'object' } });
add('get', '/api/auth/partners', 'Authentication', 'List partner and driver accounts', { security: true, response: { type: 'array', items: ref('User') } });
['approve-partner', 'toggle-status', 'delete-partner', 'restore-partner'].forEach(action => add('put', `/api/auth/${action}/{id}`, 'Authentication', `${action.split('-').map(x => x[0].toUpperCase() + x.slice(1)).join(' ')}`, { security: true, response: 'User' }));

// Shared app memberships
add('get', '/api/access', 'App Access', 'List memberships for the authenticated identity', { security: true, response: { type: 'object', properties: { memberships: { type: 'array', items: ref('AppMembership') } } } });
add('get', '/api/access/session/{app}', 'App Access', 'Validate an app-scoped session', { security: true, response: { type: 'object', properties: { user: ref('User'), membership: ref('AppMembership') } } });
add('post', '/api/access/enroll', 'App Access', 'Enroll an existing identity in another Airgo app', { description: 'The caller must first authenticate the existing identity. Vehicle and property enrollments start as pending.', security: true, body: 'EnrollmentRequest', status: '201', response: { type: 'object', properties: { message: { type: 'string' }, membership: ref('AppMembership'), applicationId: { type: 'string' }, applicationStatusToken: { type: 'string' } } } });
add('get', '/api/access/applications', 'App Access', 'List applications with vehicle documents, registered cars, and photos', { security: true, response: { type: 'array', items: ref('AppMembership') } });
add('put', '/api/access/{membershipId}/status', 'App Access', 'Approve, reject, or suspend an app membership', { security: true, body: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['approved', 'rejected', 'suspended'] } } }, response: 'AppMembership' });

// Discovery and stays
add('get', '/api/home', 'Discovery', 'Get featured stays and popular destinations', { response: { type: 'object' } });
add('get', '/api/destinations/suggest', 'Discovery', 'Suggest destinations and stays', { parameters: [query('q', { type: 'string', minLength: 2 })], response: { type: 'array', items: { type: 'object' } } });
add('get', '/api/destinations/popular', 'Discovery', 'List popular destinations', { response: { type: 'array', items: { type: 'object' } } });
add('get', '/api/stays/search', 'Discovery', 'Search available stays', { parameters: [
    query('destination'), query('checkIn', { type: 'string', format: 'date' }), query('checkOut', { type: 'string', format: 'date' }),
    query('rooms', { type: 'integer', minimum: 1, default: 1 }), query('type'), query('refundable', { type: 'boolean' }),
    query('minPrice', { type: 'number' }), query('maxPrice', { type: 'number' }), query('sort', { type: 'string', enum: ['price', 'rating'] })
], response: 'StaySearchResponse' });
add('post', '/api/locations/autocomplete', 'Discovery', 'Search Google Places predictions', { body: { type: 'object', required: ['input'], properties: { input: { type: 'string', minLength: 2, maxLength: 200 }, sessionToken: { type: 'string' }, location: ref('Coordinates') } }, status: '200', response: { type: 'object' } });
add('get', '/api/locations/places/{placeId}', 'Discovery', 'Get details for a Google place', { parameters: [query('sessionToken')], response: { type: 'object' } });

// Hotels and rooms
add('get', '/api/hotels', 'Hotels', 'List approved hotels', { response: { type: 'array', items: ref('Hotel') } });
add('post', '/api/hotels', 'Hotels', 'Create a hotel', { security: true, body: 'Hotel', response: 'Hotel' });
add('get', '/api/hotels/{id}', 'Hotels', 'Get hotel details and rooms', { parameters: [query('checkIn', { type: 'string', format: 'date' }), query('checkOut', { type: 'string', format: 'date' }), query('rooms', { type: 'integer', minimum: 1 })], response: { type: 'object', properties: { hotel: ref('Hotel'), rooms: { type: 'array', items: ref('Room') } } } });
add('delete', '/api/hotels/{id}', 'Hotels', 'Delete a hotel', { security: true });
add('get', '/api/rooms', 'Rooms', 'List approved rooms', { response: { type: 'array', items: ref('Room') } });
add('get', '/api/rooms/all-admin', 'Rooms', 'List all rooms for administration', { response: { type: 'array', items: ref('Room') } });
add('post', '/api/rooms', 'Rooms', 'Create a room category', { security: true, body: 'Room', response: 'Room' });
add('get', '/api/rooms/partner/{partnerId}', 'Rooms', 'List a partner’s room inventory', { security: true, response: { type: 'array', items: ref('Room') } });
add('get', '/api/rooms/unapproved/all', 'Rooms', 'List rooms awaiting approval', { security: true, response: { type: 'array', items: ref('Room') } });
add('get', '/api/rooms/{id}', 'Rooms', 'Get a room category', { response: 'Room' });
add('put', '/api/rooms/{id}', 'Rooms', 'Update a room category', { security: true, body: 'Room', response: 'Room' });
add('put', '/api/rooms/{id}/approve', 'Rooms', 'Approve a room category', { security: true, response: 'Room' });
add('delete', '/api/rooms/{id}', 'Rooms', 'Delete a room category', { security: true });

// Bookings and payments
add('post', '/api/bookings/quote', 'Bookings', 'Quote a stay using server pricing and availability', { body: 'QuoteRequest', status: '200', response: { type: 'object' } });
add('get', '/api/bookings', 'Bookings', 'List bookings', { response: { type: 'array', items: ref('Booking') } });
add('get', '/api/bookings/available-requests', 'Bookings', 'List available trip requests', { response: { type: 'array', items: ref('Booking') } });
add('get', '/api/bookings/partner/{partnerId}', 'Bookings', 'List bookings for a partner', { response: { type: 'array', items: ref('Booking') } });
add('get', '/api/bookings/user/{userId}', 'Bookings', 'List bookings for a user', { response: { type: 'array', items: ref('Booking') } });
add('get', '/api/bookings/user/{userId}/active-lock', 'Bookings', 'Get a user’s active trip lock', { response: { type: 'object' } });
add('post', '/api/bookings', 'Bookings', 'Create a booking', { body: 'BookingCreateRequest', response: { type: 'object', properties: { booking: ref('Booking'), bookingToken: { type: 'string' } } } });
add('get', '/api/bookings/trip-payments/all', 'Bookings', 'List the trip payment ledger', { security: true, response: { type: 'array', items: { type: 'object' } } });
add('get', '/api/bookings/{id}', 'Bookings', 'Get a booking', { security: true, response: 'Booking' });
add('put', '/api/bookings/{id}', 'Bookings', 'Update a booking', { security: true, body: { type: 'object', additionalProperties: true }, response: 'Booking' });
add('delete', '/api/bookings/{id}', 'Bookings', 'Cancel or delete an unpaid booking', { security: true, status: '200' });
add('post', '/api/bookings/{id}/claim', 'Bookings', 'Claim a trip request', { body: { type: 'object', properties: { driverId: { type: 'string' } } }, status: '200', response: 'Booking' });
add('put', '/api/bookings/{id}/status', 'Bookings', 'Update booking status', { body: { type: 'object', required: ['status'], properties: { status: { type: 'string' } } }, response: 'Booking' });
['start-trip', 'confirm-start-trip', 'end-trip', 'confirm-end-trip', 'client-confirm-payout'].forEach(action => add('put', `/api/bookings/{id}/${action}`, 'Bookings', `${action.split('-').map(x => x[0].toUpperCase() + x.slice(1)).join(' ')}`, { security: true, body: { type: 'object', additionalProperties: true }, response: 'Booking' }));
add('put', '/api/bookings/{id}/arrived', 'Bookings', 'Record that the assigned driver has arrived; ride payment is not required', { security: true, response: { type: 'object', properties: { driverArrivedAt: { type: 'string', format: 'date-time' }, booking: ref('Booking') } } });
add('post', '/api/bookings/{id}/ratings', 'Bookings', 'Rate the other trip participant', { security: true, body: 'Rating', response: { type: 'object' } });
add('post', '/api/bookings/{id}/driver-offers', 'Bookings', 'Submit a driver fare offer', { security: true, body: { type: 'object', required: ['driverId', 'amount'], properties: { driverId: { type: 'string' }, amount: { type: 'number' }, vehicleDetails: { type: 'object' } } }, response: 'Booking' });
add('put', '/api/bookings/{id}/select-driver', 'Bookings', 'Select a driver offer', { security: true, body: { type: 'object', properties: { driverId: { type: 'string' }, offerId: { type: 'string' } } }, response: 'Booking' });
add('get', '/api/bookings/{id}/invoice', 'Bookings', 'Download a paid booking invoice', { security: true, responses: { '200': { description: 'PDF invoice', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } }, '401': { $ref: '#/components/responses/Unauthorized' }, '404': { $ref: '#/components/responses/NotFound' } } });
add('post', '/api/bookings/{id}/resend-email', 'Bookings', 'Resend booking email', { security: true, status: '200' });
add('get', '/api/bookings/{id}/cancellation-quote', 'Bookings', 'Get refund eligibility and cancellation quote', { security: true, response: { type: 'object' } });
add('post', '/api/bookings/{id}/cancel', 'Bookings', 'Cancel a paid stay and request a refund', { security: true, status: '200', response: 'Booking' });
add('get', '/api/bookings/{id}/refund-status', 'Bookings', 'Get refund status', { security: true, response: { type: 'object' } });
add('post', '/api/payments/initialize', 'Payments', 'Initialize Paystack checkout; ride-hailing bookings become payable only after trip completion', { security: true, body: 'PaymentInitializeRequest', status: '200', response: { type: 'object', properties: { authorizationUrl: { type: 'string', format: 'uri' }, reference: { type: 'string' } } } });
add('get', '/api/payments/{reference}/status', 'Payments', 'Verify payment status', { security: true, response: { type: 'object' } });
add('post', '/api/payments/webhook', 'Payments', 'Receive Paystack webhook events', { security: [{ paystackSignature: [] }], body: { type: 'object', additionalProperties: true }, status: '200', response: { type: 'string' }, description: 'Paystack signs the unmodified request body with HMAC-SHA512. This operation is for Paystack, not client applications.' });

// Ride requests, cars, and drivers
add('post', '/api/ride-requests', 'Rides', 'Create a ride request', { security: true, body: 'RideRequest', response: 'RideRequest' });
add('get', '/api/ride-requests/available', 'Rides', 'Find pending ride requests within 5 km', { security: true, parameters: [query('lat', { type: 'number' }), query('lon', { type: 'number' })], response: { type: 'array', items: ref('RideRequest') } });
add('get', '/api/ride-requests/user/{userId}', 'Rides', 'List a passenger’s ride requests', { security: true, response: { type: 'array', items: ref('RideRequest') } });
add('get', '/api/ride-requests/{id}', 'Rides', 'Get one ride or delivery request for live bid polling', { security: true, response: 'RideRequest' });
add('post', '/api/ride-requests/{id}/driver-offers', 'Rides', 'Submit or replace the current driver’s fare bid', { security: true, body: { type: 'object', required: ['fare'], properties: { fare: { type: 'number', minimum: 1 }, vehicleDetails: { type: 'string' } } }, status: '200', response: 'RideRequest' });
add('delete', '/api/ride-requests/{id}/driver-offers/me', 'Rides', 'Withdraw the current driver’s bid', { security: true, status: '200', response: 'RideRequest' });
add('post', '/api/ride-requests/{id}/accept', 'Rides', 'Accept the passenger’s offered fare and create a Pending Escrow booking', { security: true, status: '200', response: { type: 'object', properties: { message: { type: 'string' }, booking: ref('Booking') } } });
add('put', '/api/ride-requests/{id}/select-driver', 'Rides', 'Select a driver bid', { security: true, body: { type: 'object', properties: { driverId: { type: 'string' }, offerId: { type: 'string' } } }, response: 'RideRequest' });
add('put', '/api/ride-requests/{id}/cancel', 'Rides', 'Cancel a ride request', { security: true, response: 'RideRequest' });
add('get', '/api/cars', 'Cars', 'List approved vehicles', { response: { type: 'array', items: ref('Car') } });
add('post', '/api/cars', 'Cars', 'Create a vehicle listing', { body: 'Car', response: 'Car' });
add('get', '/api/cars/unapproved/all', 'Cars', 'List vehicles awaiting approval', { security: true, response: { type: 'array', items: ref('Car') } });
add('put', '/api/cars/{id}/approve', 'Cars', 'Approve a vehicle', { security: true, response: 'Car' });
add('get', '/api/cars/driver/{driverId}', 'Cars', 'Get the vehicle assigned to a driver', { security: true, response: 'Car' });
add('put', '/api/cars/{id}', 'Cars', 'Update a vehicle', { security: true, body: 'Car', response: 'Car' });
add('delete', '/api/cars/{id}', 'Cars', 'Delete a vehicle', { security: true, status: '200' });
add('get', '/api/driver/me', 'Drivers', 'Get the authenticated driver profile, registered vehicle, assigned vehicle, and rating', { security: true, response: { type: 'object', properties: { driver: ref('User'), vehicle: { allOf: [ref('Car')], nullable: true }, registeredVehicle: { allOf: [ref('RegisteredVehicle')], nullable: true }, rating: { type: 'object' } } } });
add('get', '/api/driver/vehicle', 'Drivers', 'Get the authenticated driver’s assigned vehicle', { security: true, response: 'Car' });
add('get', '/api/driver/dashboard', 'Drivers', 'Get the driver home-screen summary, including registered and assigned vehicles', { security: true, response: { type: 'object', properties: { driver: ref('User'), vehicle: { allOf: [ref('Car')], nullable: true }, registeredVehicle: { allOf: [ref('RegisteredVehicle')], nullable: true }, activeTrip: { allOf: [ref('Booking')], nullable: true } } } });
add('put', '/api/driver/availability', 'Drivers', 'Go online or offline', { security: true, body: { type: 'object', required: ['isOnline'], properties: { isOnline: { type: 'boolean' }, latitude: { type: 'number' }, longitude: { type: 'number' } } }, response: { type: 'object' } });
add('put', '/api/driver/location', 'Drivers', 'Update the current driver location', { security: true, body: 'Coordinates', response: 'User' });
add('put', '/api/driver/fcm-token', 'Drivers', 'Register a driver push token', { security: true, body: { type: 'object', required: ['fcmToken'], properties: { fcmToken: { type: 'string' } } }, response: 'User' });
add('delete', '/api/driver/fcm-token', 'Drivers', 'Remove the driver push token during logout', { security: true, status: '200' });
add('get', '/api/driver/trips/active', 'Drivers', 'Get the authenticated driver’s active trip', { security: true, response: { type: 'object', properties: { trip: { allOf: [ref('Booking')], nullable: true } } } });
add('get', '/api/driver/trips', 'Drivers', 'Get paginated driver trip history', { security: true, parameters: [query('period', { type: 'string', enum: ['today', 'week', 'month', 'all'], default: 'week' }), query('status', { type: 'string', enum: ['active', 'completed', 'cancelled', 'all'] }), query('cursor', { type: 'string', format: 'date-time' }), query('limit', { type: 'integer', minimum: 1, maximum: 100 })], response: { type: 'object', properties: { trips: { type: 'array', items: ref('Booking') }, page: ref('Page') } } });
add('get', '/api/driver/earnings/summary', 'Drivers', 'Get driver earnings totals', { security: true, parameters: [query('period', { type: 'string', enum: ['today', 'week', 'month', 'all'], default: 'week' })], response: 'EarningsSummary' });
add('get', '/api/driver/payouts', 'Drivers', 'Get paginated driver payouts', { security: true, parameters: [query('cursor', { type: 'string', format: 'date-time' }), query('limit', { type: 'integer', minimum: 1, maximum: 100 })], response: { type: 'object' } });
add('get', '/api/driver/wallet', 'Drivers', 'Get the escrow earnings wallet and recent transactions', { security: true, response: { type: 'object' } });
add('get', '/api/driver/chats', 'Drivers', 'Get the driver’s conversation inbox', { security: true, parameters: [query('limit', { type: 'integer', minimum: 1, maximum: 50 })], response: { type: 'object' } });
add('get', '/api/driver/notification-preferences', 'Drivers', 'Get driver notification preferences', { security: true, response: { type: 'object' } });
add('put', '/api/driver/notification-preferences', 'Drivers', 'Update driver notification preferences', { security: true, body: { type: 'object', properties: { rideRequests: { type: 'boolean' }, tripUpdates: { type: 'boolean' }, chatMessages: { type: 'boolean' }, payouts: { type: 'boolean' }, promotions: { type: 'boolean' } } }, response: { type: 'object' } });
add('put', '/api/driver/bookings/{id}/counter-offer', 'Drivers', 'Accept, reject, or counter a passenger offer', { security: true, body: { type: 'object', required: ['action'], properties: { action: { type: 'string', enum: ['accept', 'reject', 'counter'] }, fare: { type: 'number', minimum: 1 } } }, response: { type: 'object' } });

// Chat and users
add('get', '/api/chats/booking/{bookingId}', 'Chat', 'Get messages for a booking', { security: true, response: { type: 'array', items: { type: 'object' } } });
add('post', '/api/chats/message', 'Chat', 'Send a booking message', { security: true, body: { type: 'object', required: ['bookingId', 'text'], properties: { bookingId: { type: 'string' }, text: { type: 'string' } } }, response: { type: 'object' } });
add('get', '/api/chats/active', 'Chat', 'List active booking conversations', { security: true, response: { type: 'array', items: { type: 'object' } } });
add('put', '/api/user/fcm-token', 'Users', 'Register a user push token', { security: true, body: { type: 'object', required: ['userId', 'fcmToken'], properties: { userId: { type: 'string' }, fcmToken: { type: 'string' } } }, response: 'User' });
add('get', '/api/user/partner/stats/{userId}', 'Users', 'Get partner dashboard statistics', { response: { type: 'object' } });
add('get', '/api/user/superadmin/stats', 'Users', 'Get platform statistics', { security: true, response: { type: 'object' } });
add('get', '/api/user/banks', 'Users', 'List Paystack-supported banks', { security: true, response: { type: 'array', items: { type: 'object' } } });
add('post', '/api/user/bank-setup', 'Users', 'Verify a bank account and create a payout recipient', { security: true, body: { type: 'object', required: ['accountNumber', 'bankCode'], properties: { accountNumber: { type: 'string', pattern: '^\\d{10}$' }, bankCode: { type: 'string' } } }, response: { type: 'object' } });

// Partner portal
add('post', '/api/partner/uploads', 'Partners', 'Upload a partner image', { security: true, body: { type: 'object', properties: { image: { type: 'string', description: 'Base64 data URL' } } }, response: { type: 'object' } });
add('get', '/api/partner/dashboard', 'Partners', 'Get partner dashboard', { security: true, response: { type: 'object' } });
add('get', '/api/partner/listings', 'Partners', 'List the current partner’s properties', { security: true, response: { type: 'array', items: ref('Hotel') } });
add('post', '/api/partner/properties', 'Partners', 'Create a property', { security: true, body: 'Hotel', response: 'Hotel' });
add('get', '/api/partner/properties/{id}', 'Partners', 'Get an owned property', { security: true, response: { type: 'object' } });
add('put', '/api/partner/properties/{id}', 'Partners', 'Update an owned property', { security: true, body: 'Hotel', response: 'Hotel' });
add('delete', '/api/partner/properties/{id}', 'Partners', 'Delete an owned property', { security: true });
add('post', '/api/partner/properties/{id}/rooms', 'Partners', 'Create a room under a property', { security: true, body: 'Room', response: 'Room' });
add('get', '/api/partner/rooms/{id}', 'Partners', 'Get an owned room and recent bookings', { security: true, response: { type: 'object' } });
add('put', '/api/partner/rooms/{id}', 'Partners', 'Update an owned room', { security: true, body: 'Room', response: 'Room' });
add('delete', '/api/partner/rooms/{id}', 'Partners', 'Delete an owned room', { security: true });
add('put', '/api/partner/properties/{id}/calendar', 'Partners', 'Set blocked property dates', { security: true, body: { type: 'object', required: ['blockedDates'], properties: { blockedDates: { type: 'array', items: { type: 'object', required: ['from', 'to'], properties: { from: { type: 'string', format: 'date' }, to: { type: 'string', format: 'date' } } } } } }, response: { type: 'object' } });
add('get', '/api/partner/earnings', 'Partners', 'Get partner earnings', { security: true, response: { type: 'object' } });
add('get', '/api/partner/profile', 'Partners', 'Get partner profile', { security: true, response: 'User' });
add('put', '/api/partner/profile', 'Partners', 'Update partner profile', { security: true, body: 'User', response: 'User' });
add('put', '/api/partner/profile/payout', 'Partners', 'Configure partner payout account', { security: true, body: { type: 'object', required: ['bankName', 'bankCode', 'accountNumber'], properties: { bankName: { type: 'string' }, bankCode: { type: 'string' }, accountNumber: { type: 'string', pattern: '^\\d{10}$' } } }, response: 'User' });

// Affiliates, coupons, newsletter, and phone verification
add('get', '/api/affiliates', 'Affiliates', 'List affiliates', { security: true, response: { type: 'array', items: { type: 'object' } } });
add('post', '/api/affiliates/apply', 'Affiliates', 'Submit an affiliate application', { body: { type: 'object', required: ['name', 'email', 'phone', 'websiteOrChannel', 'strategy', 'password'], properties: { name: { type: 'string' }, email: { type: 'string', format: 'email' }, phone: { type: 'string' }, websiteOrChannel: { type: 'string' }, strategy: { type: 'string' }, password: { type: 'string', format: 'password' } } }, response: { type: 'object' } });
add('post', '/api/affiliates/login', 'Affiliates', 'Log in to the affiliate portal', { body: 'LoginRequest', status: '200', response: { type: 'object' } });
add('get', '/api/affiliates/by-email/{email}', 'Affiliates', 'Get affiliate performance', { security: true, response: { type: 'object' } });
add('put', '/api/affiliates/{id}/status', 'Affiliates', 'Approve or reject an affiliate', { security: true, body: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['Pending', 'Approved', 'Rejected'] } } }, response: { type: 'object' } });
add('put', '/api/affiliates/{id}/toggle-active', 'Affiliates', 'Toggle affiliate access', { security: true, response: { type: 'object' } });
add('post', '/api/affiliates/{id}/disburse', 'Affiliates', 'Record an affiliate disbursement', { security: true, response: { type: 'object' } });
add('delete', '/api/affiliates/{id}', 'Affiliates', 'Delete an affiliate', { security: true, status: '200' });
add('post', '/api/coupons/validate', 'Coupons', 'Validate a coupon', { body: { type: 'object', required: ['code'], properties: { code: { type: 'string' } } }, status: '200', response: { type: 'object' } });
add('post', '/api/coupons', 'Coupons', 'Create a coupon', { security: true, body: { type: 'object', required: ['code', 'discountValue'], properties: { code: { type: 'string' }, discountType: { type: 'string', enum: ['percentage', 'fixed'] }, discountValue: { type: 'number' }, expiresAt: { type: 'string', format: 'date-time' } } }, response: { type: 'object' } });
add('get', '/api/coupons', 'Coupons', 'List coupons', { security: true, response: { type: 'array', items: { type: 'object' } } });
add('post', '/api/newsletter/subscribe', 'Newsletter', 'Subscribe to the newsletter', { body: { type: 'object', required: ['email'], properties: { email: { type: 'string', format: 'email' }, source: { type: 'string' } } }, response: { type: 'object' } });
add('get', '/api/newsletter/subscribers', 'Newsletter', 'List newsletter subscribers', { security: true, parameters: [query('page', { type: 'integer', minimum: 1 }), query('limit', { type: 'integer', minimum: 1, maximum: 100 }), query('search'), query('filter', { type: 'string', enum: ['all', 'active', 'unsubscribed'] })], response: { type: 'object' } });
add('delete', '/api/newsletter/subscribers/{id}', 'Newsletter', 'Delete a subscriber', { security: true, status: '200' });
add('patch', '/api/newsletter/subscribers/{id}/toggle', 'Newsletter', 'Toggle a subscription', { security: true, response: { type: 'object' } });
add('get', '/api/newsletter/export', 'Newsletter', 'Export subscribers as CSV', { security: true, responses: { '200': { description: 'CSV export', content: { 'text/csv': { schema: { type: 'string' } } } }, '401': { $ref: '#/components/responses/Unauthorized' } } });
add('get', '/api/newsletter/audience-counts', 'Newsletter', 'Get broadcast audience counts', { security: true, response: { type: 'object' } });
add('post', '/api/newsletter/broadcast', 'Newsletter', 'Send a newsletter broadcast', { security: true, body: { type: 'object', required: ['subject', 'bodyText'], properties: { subject: { type: 'string' }, headline: { type: 'string' }, bodyText: { type: 'string' }, ctaText: { type: 'string' }, ctaLink: { type: 'string', format: 'uri' }, promoCode: { type: 'string' }, targetAudience: { type: 'string' }, testEmail: { type: 'string', format: 'email' } } }, status: '200', response: { type: 'object' } });
add('get', '/api/newsletter/unsubscribe/{token}', 'Newsletter', 'Unsubscribe using an email token', { responses: { '200': { description: 'HTML confirmation page', content: { 'text/html': { schema: { type: 'string' } } } }, '400': { $ref: '#/components/responses/BadRequest' } } });
add('post', '/api/phone/send-code', 'Phone', 'Send an SMS verification code', { body: { type: 'object', required: ['phone'], properties: { phone: { type: 'string' } } }, status: '200' });
add('post', '/api/phone/verify-code', 'Phone', 'Verify an SMS code', { body: { type: 'object', required: ['phone', 'code'], properties: { phone: { type: 'string' }, code: { type: 'string' } } }, status: '200', response: { type: 'object', properties: { verificationToken: { type: 'string' } } } });

module.exports = spec;
