import { ReactNode } from 'react';
import { Button, Stack, Text } from '@mantine/core';
import { Link } from 'react-router-dom';
import { usePageAccess, type AccessPage } from './access-api';
export default function PageAccess({page,execute=false,children}:{page:AccessPage;execute?:boolean;children:ReactNode}) {
 const access=usePageAccess(page);
 if(!access.ready)return null;
 if(execute?!access.canExecute:!access.canRead)return <Stack><Text>{page} access is not available for your groups.</Text><Button component={Link} to="/profile" variant="default" w="fit-content">Open profile</Button></Stack>;
 return children;
}
